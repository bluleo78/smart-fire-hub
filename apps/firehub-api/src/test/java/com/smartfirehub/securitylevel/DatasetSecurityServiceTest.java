package com.smartfirehub.securitylevel;

import static com.smartfirehub.jooq.Tables.DATASET;
import static com.smartfirehub.jooq.Tables.DATASET_ACCESS_GRANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.jooq.Tables;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetAction;
import com.smartfirehub.securitylevel.dto.AddAccessGrantRequest;
import com.smartfirehub.securitylevel.dto.ChangeDatasetLevelRequest;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository.GrantSubject;
import com.smartfirehub.securitylevel.service.DatasetSecurityService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/** 데이터셋 단위 보안 규칙(스펙 §4.5 clone 행, §4.7 데이터셋 하향·허용 목록). */
class DatasetSecurityServiceTest extends IntegrationTestBase {

  @Autowired protected DSLContext dsl;
  @Autowired protected PasswordEncoder encoder;
  @Autowired protected DatasetSecurityService service;
  @Autowired private DatasetRepository datasetRepository;

  protected SecurityFixture fx;
  protected final List<Long> datasets = new ArrayList<>();
  protected final List<Long> users = new ArrayList<>();
  protected final List<Long> roles = new ArrayList<>();
  protected long creatorId;

  @BeforeEach
  void baseSetUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    creatorId = fx.createUser("dss_creator");
    users.add(creatorId);
  }

  @AfterEach
  void baseTearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasets.forEach(fx::deleteDatasetRow);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  protected long dataset(String level) {
    long id = fx.createDatasetRow("dss_" + System.nanoTime(), fx.levelId(level), creatorId);
    datasets.add(id);
    return id;
  }

  @Test
  void clone_inheritsSourceLevel() {
    long src = dataset("민감");
    long copy = dataset("내부");
    service.inheritFromSource(src, copy, creatorId);
    assertThat(levelOf(copy)).isEqualTo(fx.levelId("민감"));
  }

  @Test
  void clone_copiesAllowlist_soCopyIsNotOrphaned() {
    long src = dataset("기밀");
    long viewer = fx.createUser("dss_viewer");
    users.add(viewer);
    fx.grantUser(src, viewer);
    long copy = dataset("내부");
    service.inheritFromSource(src, copy, creatorId);
    List<Long> grantedUsers =
        inTenantFixture(
            () ->
                dsl.select(DATASET_ACCESS_GRANT.USER_ID)
                    .from(DATASET_ACCESS_GRANT)
                    .where(DATASET_ACCESS_GRANT.DATASET_ID.eq(copy))
                    .fetch(DATASET_ACCESS_GRANT.USER_ID));
    assertThat(grantedUsers).containsExactly(viewer);
  }

  @Autowired private ClearanceResolver clearanceResolver;
  @Autowired private DatasetAccessGuard accessGuard;
  @Autowired private TenantProvisioningService provisioning;

  /** 지정 등급 자격 + 등급 변경·허용 목록 권한을 가진 사용자의 열람 자격. */
  private Clearance userWithLevel(String level) {
    long uid = fx.createUser("dss_u");
    users.add(uid);
    fx.removeUserRole(uid);
    long rid =
        fx.createRole(
            "dss_r_" + System.nanoTime(),
            fx.levelId(level),
            "dataset:read",
            "dataset:classify",
            "dataset:grant");
    roles.add(rid);
    fx.assignRole(uid, rid);
    return clearanceResolver.resolve(uid);
  }

  private String codeOf(Throwable e) {
    return ((CodedApiException) e).code();
  }

  private int auditCount(long userId, String... actions) {
    return inTenantFixture(
        () ->
            dsl.fetchCount(
                Tables.AUDIT_LOG,
                Tables.AUDIT_LOG.USER_ID.eq(userId).and(Tables.AUDIT_LOG.ACTION_TYPE.in(actions))));
  }

  @Test
  void classifyAboveOwnClearance_isForbidden() {
    var caller = userWithLevel("민감");
    long ds = dataset("내부");
    assertThatThrownBy(
            () ->
                service.changeLevel(
                    ds, new ChangeDatasetLevelRequest(fx.levelId("기밀"), null), caller))
        .isInstanceOf(CodedApiException.class)
        .extracting(this::codeOf)
        .isEqualTo("CLASSIFY_ABOVE_CLEARANCE");
  }

  @Test
  void downgrade_requiresReasonOf10Chars() {
    var caller = userWithLevel("민감");
    long ds = dataset("민감");
    assertThatThrownBy(
            () ->
                service.changeLevel(
                    ds, new ChangeDatasetLevelRequest(fx.levelId("내부"), "   짧은사유   "), caller))
        .extracting(this::codeOf)
        .isEqualTo("DOWNGRADE_REASON_REQUIRED");
    service.changeLevel(
        ds, new ChangeDatasetLevelRequest(fx.levelId("내부"), "공개 보고서 반영으로 등급 하향"), caller);
    assertThat(levelOf(ds)).isEqualTo(fx.levelId("내부"));
  }

  @Test
  void changeToAllowlistLevel_seedsCaller() {
    var caller = userWithLevel("기밀");
    long ds = dataset("내부");
    service.changeLevel(ds, new ChangeDatasetLevelRequest(fx.levelId("기밀"), null), caller);
    List<Long> grantedUsers =
        inTenantFixture(
            () ->
                dsl.select(DATASET_ACCESS_GRANT.USER_ID)
                    .from(DATASET_ACCESS_GRANT)
                    .where(DATASET_ACCESS_GRANT.DATASET_ID.eq(ds))
                    .fetch(DATASET_ACCESS_GRANT.USER_ID));
    assertThat(grantedUsers).containsExactly(caller.userId());
    assertThat(auditCount(caller.userId(), "DATASET_SECURITY_LEVEL_CHANGE")).isEqualTo(1);
  }

  private long levelOf(long ds) {
    return inTenantFixture(
        () ->
            dsl.select(DATASET.SECURITY_LEVEL_ID)
                .from(DATASET)
                .where(DATASET.ID.eq(ds))
                .fetchSingle(DATASET.SECURITY_LEVEL_ID));
  }

  private int grantCount(long ds) {
    return inTenantFixture(
        () -> dsl.fetchCount(DATASET_ACCESS_GRANT, DATASET_ACCESS_GRANT.DATASET_ID.eq(ds)));
  }

  /** WD-2062 — 기준값이 낡았으면 편집 충돌이고 아무것도 바뀌지 않는다. 하향 사유 검사보다 먼저 거부한다. */
  @Test
  void changeLevel_staleExpected_conflictsAndChangesNothing() {
    var caller = userWithLevel("기밀");
    long ds = dataset("민감");
    // "공개" 는 사유 없는 하향, "기밀" 은 본인 시드가 따라붙는 허용 목록 등급이다.
    for (String target : List.of("공개", "기밀")) {
      assertThatThrownBy(
              () ->
                  service.changeLevel(
                      ds,
                      new ChangeDatasetLevelRequest(fx.levelId(target), null, fx.levelId("내부")),
                      caller))
          .isInstanceOf(CodedApiException.class)
          .extracting(this::codeOf)
          .isEqualTo("EDIT_CONFLICT");
    }
    assertThat(levelOf(ds)).isEqualTo(fx.levelId("민감"));
    assertThat(auditCount(caller.userId(), "DATASET_SECURITY_LEVEL_CHANGE")).isZero();
    assertThat(grantCount(ds)).isZero();
  }

  @Test
  void changeLevel_matchingExpected_succeeds() {
    var caller = userWithLevel("민감");
    long ds = dataset("내부");
    service.changeLevel(
        ds, new ChangeDatasetLevelRequest(fx.levelId("민감"), null, fx.levelId("내부")), caller);
    assertThat(levelOf(ds)).isEqualTo(fx.levelId("민감"));
  }

  /** WD-2062 리뷰 후속 — 그사이 삭제된 데이터셋은 500 이 아니라 「데이터셋 없음」(404)이다. */
  @Test
  void changeLevel_missingDataset_throwsNotFound() {
    var caller = userWithLevel("민감");
    assertThatThrownBy(
            () ->
                service.changeLevel(
                    -1L, new ChangeDatasetLevelRequest(fx.levelId("내부"), null, null), caller))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  /** 데이터 적재의 잠금(KEY SHARE)이 잡혀 있어도 등급 변경은 기다리지 않는다 — FOR UPDATE 를 쓰면 여기서 걸린다. */
  @Test
  void changeLevel_notBlockedByDataWriteLock() throws Exception {
    var caller = userWithLevel("민감");
    long ds = dataset("내부");
    var req = new ChangeDatasetLevelRequest(fx.levelId("민감"), null, fx.levelId("내부"));
    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> assertThat(datasetRepository.lockForDataWrite(ds)).isPresent(),
            () -> {
              service.changeLevel(ds, req, caller);
              return true;
            });
    assertThat(outcome.secondBlocked()).isFalse();
    assertThat(outcome.secondError()).isNull();
    assertThat(levelOf(ds)).isEqualTo(fx.levelId("민감"));
  }

  /** 같은 기준값의 동시 변경은 하나만 성공한다 — 뒤 요청은 앞 커밋을 기다렸다가 바뀐 등급을 읽고 충돌한다. */
  @Test
  void changeLevel_concurrentSameExpected_onlyOneWins() throws Exception {
    var caller = userWithLevel("민감");
    long ds = dataset("내부");
    var req = new ChangeDatasetLevelRequest(fx.levelId("민감"), null, fx.levelId("내부"));
    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> service.changeLevel(ds, req, caller),
            () -> {
              service.changeLevel(ds, req, caller);
              return true;
            });
    assertThat(outcome.secondBlocked()).isTrue();
    assertThat(outcome.secondError()).isInstanceOf(CodedApiException.class);
    assertThat(codeOf(outcome.secondError())).isEqualTo("EDIT_CONFLICT");
    assertThat(auditCount(caller.userId(), "DATASET_SECURITY_LEVEL_CHANGE")).isEqualTo(1);
  }

  @Test
  void removeLastGrant_isRejected_onAllowlistLevel() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    fx.grantUser(ds, caller.userId());
    long grantId = service.listGrants(ds).get(0).id();
    assertThatThrownBy(() -> service.removeGrant(ds, grantId, caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("ALLOWLIST_LAST_ENTRY");
  }

  /** 기본 사용자(USER 역할 = 내부 자격)를 만들어 허용 목록에 넣을 "자격 미달(기밀 데이터셋 기준)" 대상으로 쓴다. */
  private long insufficientUser() {
    long uid = fx.createUser("dss_low");
    users.add(uid);
    return uid;
  }

  /**
   * 데이터셋 허용 목록에서 지정 사용자 항목의 id 를 찾는다. 삭제 테스트가 항목 id 를 알아야 하는데, 항목은 {@code fx.grantUser} 로 넣어 id 를
   * 돌려받지 못하므로 서비스의 {@code listGrants} 응답에서 사용자 항목을 골라 쓴다(없으면 실패).
   */
  private long grantIdOfUser(long ds, long userId) {
    return service.listGrants(ds).stream()
        .filter(g -> "USER".equals(g.type()) && g.subjectId() == userId)
        .findFirst()
        .orElseThrow()
        .id();
  }

  /** WD-1408 — 자격 충분한 마지막 항목(본인)을 지우면 남는 항목이 자격 미달뿐이라 거부된다. 목록은 그대로. */
  @Test
  void removeGrant_lastSufficientEntry_isRejected() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long low = insufficientUser();
    fx.grantUser(ds, caller.userId());
    fx.grantUser(ds, low);
    long callerGrant = grantIdOfUser(ds, caller.userId());
    assertThatThrownBy(() -> service.removeGrant(ds, callerGrant, caller.userId()))
        .isInstanceOf(CodedApiException.class)
        .extracting(this::codeOf)
        .isEqualTo("ALLOWLIST_LAST_SUFFICIENT_ENTRY");
    assertThat(service.listGrants(ds)).hasSize(2);
  }

  /** WD-1408 — 자격 미달 항목은 지워도 충분한 항목 수가 그대로라 허용된다. */
  @Test
  void removeGrant_insufficientEntry_isAllowed() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long low = insufficientUser();
    fx.grantUser(ds, caller.userId());
    fx.grantUser(ds, low);
    service.removeGrant(ds, grantIdOfUser(ds, low), caller.userId());
    var left = service.listGrants(ds);
    assertThat(left).hasSize(1);
    assertThat(left.get(0).subjectId()).isEqualTo(caller.userId());
  }

  /** WD-1408 — 이미 충분한 항목이 없는(고아) 데이터셋에서도 미달 항목은 정리할 수 있고, 마지막 하나는 기존 규칙으로 막힌다. */
  @Test
  void removeGrant_whenAlreadyNoSufficient_allowsRemovingInsufficient() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long low1 = insufficientUser();
    long low2 = insufficientUser();
    fx.grantUser(ds, low1);
    fx.grantUser(ds, low2);
    service.removeGrant(ds, grantIdOfUser(ds, low1), caller.userId());
    long lastGrant = grantIdOfUser(ds, low2);
    assertThatThrownBy(() -> service.removeGrant(ds, lastGrant, caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("ALLOWLIST_LAST_ENTRY");
    assertThat(service.listGrants(ds)).hasSize(1);
  }

  /** WD-1408 — 자격 충분한 항목이 둘이면 하나를 지워도 다른 하나가 남으므로 허용된다(역할 항목 포함 판정 확인은 사용자 둘로 충분). */
  @Test
  void removeGrant_oneOfTwoSufficientEntries_isAllowed() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long other = userWithLevel("기밀").userId();
    fx.grantUser(ds, caller.userId());
    fx.grantUser(ds, other);
    service.removeGrant(ds, grantIdOfUser(ds, caller.userId()), caller.userId());
    var left = service.listGrants(ds);
    assertThat(left).hasSize(1);
    assertThat(left.get(0).subjectId()).isEqualTo(other);
  }

  /** 주어진 등급 자격의 역할(권한 없음) — 구성원은 따로 배정한다. */
  private long plainRole(String level) {
    long rid = fx.createRole("dss_pr_" + System.nanoTime(), fx.levelId(level));
    roles.add(rid);
    return rid;
  }

  /** 기본 USER 역할을 뗀 사용자 — 자격이 지정한 역할들로만 정해진다. */
  private long userHaving(long... roleIds) {
    long uid = fx.createUser("dss_m");
    users.add(uid);
    fx.removeUserRole(uid);
    for (long r : roleIds) {
      fx.assignRole(uid, r);
    }
    return uid;
  }

  /** WD-1410 기준 1 — 구성원 0명인 역할 항목은 열람자가 아니므로, 사용자 A 를 지우면 열람자가 0명이 되어 거부된다. 목록은 그대로. */
  @Test
  void removeGrant_emptyRoleEntryDoesNotCountAsViewer() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long a = userHaving(plainRole("기밀"));
    long emptyRole = plainRole("기밀"); // 구성원 0명
    fx.grantUser(ds, a);
    fx.grantRole(ds, emptyRole);
    long grantA = grantIdOfUser(ds, a);
    assertThatThrownBy(() -> service.removeGrant(ds, grantA, caller.userId()))
        .isInstanceOf(CodedApiException.class)
        .extracting(this::codeOf)
        .isEqualTo("ALLOWLIST_LAST_SUFFICIENT_ENTRY");
    assertThat(service.listGrants(ds)).hasSize(2);
  }

  /**
   * WD-1410 기준 2 — 항목 역할(내부 등급)의 구성원 M 이 다른 기밀 역할도 가졌다면 M 은 열람자다. 사용자 A 를 지워도 M 이 열람할 수 있으므로 허용되고,
   * 지운 뒤 M 이 실제로 데이터셋을 연다(VIEW 허용).
   */
  @Test
  void removeGrant_lowRoleWithOtherTopRoleMember_isAllowed() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long secretRole = plainRole("기밀");
    long a = userHaving(secretRole);
    long lowRole = plainRole("내부");
    long m = userHaving(lowRole, secretRole);
    fx.grantUser(ds, a);
    fx.grantRole(ds, lowRole);
    service.removeGrant(ds, grantIdOfUser(ds, a), caller.userId());
    assertThat(service.listGrants(ds)).hasSize(1);
    assertThat(
            accessGuard.check(clearanceResolver.resolve(m), ds, DatasetAction.VIEW, null).allowed())
        .isTrue();
  }

  /** WD-1410 기준 3 — 비활성 계정 항목은 열람자가 아니므로, 활성 사용자 A 를 지우면 열람자가 0명이 되어 거부된다. */
  @Test
  void removeGrant_inactiveUserEntryDoesNotCount() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long secretRole = plainRole("기밀");
    long a = userHaving(secretRole);
    long b = userHaving(secretRole);
    inTenantFixture(
        () ->
            dsl.update(Tables.USER)
                .set(Tables.USER.IS_ACTIVE, false)
                .where(Tables.USER.ID.eq(b))
                .execute());
    fx.grantUser(ds, a);
    fx.grantUser(ds, b);
    long grantA = grantIdOfUser(ds, a);
    assertThatThrownBy(() -> service.removeGrant(ds, grantA, caller.userId()))
        .isInstanceOf(CodedApiException.class)
        .extracting(this::codeOf)
        .isEqualTo("ALLOWLIST_LAST_SUFFICIENT_ENTRY");
    assertThat(service.listGrants(ds)).hasSize(2);
  }

  /**
   * WD-1410 기준 4 — 이미 열람자가 0명인(구성원 없는 역할 + 비활성 사용자뿐) 데이터셋에서도 열람자 수가 줄지 않는 항목은 정리할 수 있고, 마지막 1개는 기존
   * 규칙(ALLOWLIST_LAST_ENTRY)으로 막힌다.
   */
  @Test
  void removeGrant_alreadyNoViewer_allowsCleanupButNotLastEntry() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long b = userHaving(plainRole("기밀"));
    inTenantFixture(
        () ->
            dsl.update(Tables.USER)
                .set(Tables.USER.IS_ACTIVE, false)
                .where(Tables.USER.ID.eq(b))
                .execute());
    long emptyRole = plainRole("기밀");
    fx.grantUser(ds, b);
    fx.grantRole(ds, emptyRole);
    // 열람자가 이미 0명 — 어느 쪽을 지워도 이번 삭제 탓에 0명이 되는 것이 아니다.
    service.removeGrant(ds, grantIdOfUser(ds, b), caller.userId());
    long last = service.listGrants(ds).get(0).id();
    assertThatThrownBy(() -> service.removeGrant(ds, last, caller.userId()))
        .isInstanceOf(CodedApiException.class)
        .extracting(this::codeOf)
        .isEqualTo("ALLOWLIST_LAST_ENTRY");
    assertThat(service.listGrants(ds)).hasSize(1);
  }

  /** WD-1410 기준 5 — 등급이 ADMIN 우회면 시스템 ADMIN 도 열람자다. 유일하게 열람 가능한 사용자 A 항목을 지워도 ADMIN 이 있으므로 허용된다. */
  @Test
  void removeGrant_adminBypassWithSystemAdmin_isAllowed() {
    var caller = userWithLevel("기밀");
    long secretLevel = fx.levelId("기밀");
    long ds = dataset("기밀");
    long a = userHaving(plainRole("기밀"));
    long low = insufficientUser();
    long adminRoleId =
        inTenantFixture(
            () ->
                dsl.select(Tables.ROLE.ID)
                    .from(Tables.ROLE)
                    .where(Tables.ROLE.NAME.eq("ADMIN").and(Tables.ROLE.IS_SYSTEM.isTrue()))
                    .fetchSingle(Tables.ROLE.ID));
    userHaving(adminRoleId);
    fx.grantUser(ds, a);
    fx.grantUser(ds, low);
    long grantA = grantIdOfUser(ds, a);
    fx.setLevelFlags(secretLevel, true, true);
    try {
      service.removeGrant(ds, grantA, caller.userId());
    } finally {
      fx.setLevelFlags(secretLevel, true, false); // V133 시드값으로 원복
    }
    assertThat(service.listGrants(ds)).hasSize(1);
  }

  /**
   * 코드리뷰 CR4 — 항목 2개에서 두 요청이 동시에 서로 다른 항목을 지워도 목록이 비면 안 된다. 결정적으로 재현한다: 첫 요청(tx1)이 제거를 끝내고 커밋 전에 멈춘
   * 사이 두 번째 요청(tx2)을 시작해, tx2 가 데이터셋 행 잠금에서 <b>대기</b>하는지 pg_stat_activity 로 확인한 뒤 tx1 을 커밋한다. 잠금이
   * 없으면 tx2 는 대기 없이 개수 2 를 읽고 통과해 목록이 비므로(대기 감지 시간 초과 + 개수 0) 이 테스트가 실패한다.
   */
  @Test
  void concurrentRemovalOfLastTwoGrants_keepsOneEntry() throws Exception {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    // WD-1408: 남는 항목이 자격 미달이면 새 규칙(ALLOWLIST_LAST_SUFFICIENT_ENTRY)이 먼저 걸리므로, 둘째 항목도 기밀 자격으로 맞춰
    // 이 테스트의 의도(동시 제거 직렬화 → ALLOWLIST_LAST_ENTRY)를 보존한다.
    long other = userWithLevel("기밀").userId();
    fx.grantUser(ds, caller.userId());
    fx.grantUser(ds, other);
    List<Long> grantIds = service.listGrants(ds).stream().map(g -> g.id()).toList();
    assertThat(grantIds).hasSize(2);

    var removed = new java.util.concurrent.CountDownLatch(1);
    var release = new java.util.concurrent.CountDownLatch(1);
    var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
    try {
      var tx1 =
          pool.submit(
              () -> {
                TenantContext.set(DEFAULT_TEST_TENANT_ID);
                try {
                  // 예외적으로 프로덕션 호출을 바깥 트랜잭션으로 감싼다 — 커밋 전 시점을 붙잡아야 경합을 결정적으로 만들 수 있다. 배선
                  // (스스로 트랜잭션·테넌트를 세우는가)은 tx2 가 감싸지 않은 호출로 함께 검증한다.
                  TenantRlsTestSupport.runInTenantTransaction(
                      fixtureTransactionTemplate,
                      DEFAULT_TEST_TENANT_ID,
                      () -> {
                        service.removeGrant(ds, grantIds.get(0), caller.userId());
                        removed.countDown();
                        try {
                          // 커밋 전 멈춤 — tx2 가 이 사이에 개수를 읽게 한다.
                          release.await(30, java.util.concurrent.TimeUnit.SECONDS);
                        } catch (InterruptedException e) {
                          Thread.currentThread().interrupt();
                        }
                      });
                } finally {
                  TenantContext.clear();
                }
                return null;
              });
      assertThat(removed.await(30, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
      var tx2 =
          pool.submit(
              () -> {
                TenantContext.set(DEFAULT_TEST_TENANT_ID);
                try {
                  service.removeGrant(ds, grantIds.get(1), caller.userId());
                  return (Throwable) null;
                } catch (Throwable e) {
                  return e;
                } finally {
                  TenantContext.clear();
                }
              });
      // tx2 가 tx1 커밋 전까지 끝나지 않아야 한다(데이터셋 행 잠금 대기). 잠금이 없으면 tx2 는 대기 없이 바로 끝난다.
      // 테스트 커넥션 풀이 2개라(tx1·tx2 가 모두 점유) pg_stat_activity 를 조회할 커넥션이 없어 시간으로 관측한다.
      Thread.sleep(1_500);
      boolean blocked = !tx2.isDone();
      release.countDown();
      tx1.get(30, java.util.concurrent.TimeUnit.SECONDS);
      Throwable second = tx2.get(30, java.util.concurrent.TimeUnit.SECONDS);
      assertThat(blocked).as("두 번째 제거는 첫 제거 커밋 전까지 데이터셋 행 잠금에서 대기해야 한다").isTrue();
      assertThat(second).isInstanceOf(CodedApiException.class);
      assertThat(codeOf(second)).isEqualTo("ALLOWLIST_LAST_ENTRY");
      assertThat(service.listGrants(ds)).hasSize(1);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  @Test
  void addGrant_nonMemberOrBothSubjects_isRejected() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    assertThatThrownBy(
            () ->
                service.addGrant(
                    ds, new AddAccessGrantRequest(9_000_000_002L, null), caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("GRANT_SUBJECT_INVALID");
    assertThatThrownBy(
            () ->
                service.addGrant(
                    ds, new AddAccessGrantRequest(caller.userId(), 1L), caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("GRANT_SUBJECT_INVALID");
    assertThatThrownBy(
            () -> service.addGrant(ds, new AddAccessGrantRequest(null, null), caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("GRANT_SUBJECT_INVALID");
  }

  @Test
  void addAndRemoveGrant_areAudited() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long other = fx.createUser("dss_other");
    users.add(other);
    fx.grantUser(ds, caller.userId());
    var added = service.addGrant(ds, new AddAccessGrantRequest(other, null), caller.userId());
    assertThat(added.type()).isEqualTo("USER");
    service.removeGrant(ds, added.id(), caller.userId());
    assertThat(
            auditCount(caller.userId(), "DATASET_ACCESS_GRANT_ADD", "DATASET_ACCESS_GRANT_REMOVE"))
        .isEqualTo(2);
  }

  @Test
  void addGrant_sameSubjectTwice_isIdempotent() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long rid = roles.get(0);
    var first = service.addGrant(ds, new AddAccessGrantRequest(null, rid), caller.userId());
    var second = service.addGrant(ds, new AddAccessGrantRequest(null, rid), caller.userId());
    assertThat(first.type()).isEqualTo("ROLE");
    assertThat(second.id()).isEqualTo(first.id());
    assertThat(service.listGrants(ds)).hasSize(1);
    assertThat(auditCount(caller.userId(), "DATASET_ACCESS_GRANT_ADD")).isEqualTo(1);
  }

  /**
   * 후속 F5(b) — 같은 대상 동시 추가 경합. tx1 이 같은 항목을 넣고 커밋 전에 멈춘 사이 addGrant 를 부르면 사전 조회는 미커밋 행을 못 봐 통과하고
   * INSERT 가 유니크 인덱스에서 대기한다. tx1 커밋 뒤에도 순차 중복 추가({@link #addGrant_sameSubjectTwice_isIdempotent})와
   * 같은 계약이어야 한다: 예외 없이 기존(승자) 항목을 돌려주고, 새 항목·감사는 남기지 않는다. 예전에는 유니크 위반이 그대로 터졌다.
   */
  @Test
  void addGrant_racingSameSubject_returnsWinnerWithoutAudit() throws Exception {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long other = fx.createUser("dss_race");
    users.add(other);
    var winner = new java.util.concurrent.atomic.AtomicLong();

    var out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                winner.set(
                    dsl.insertInto(DATASET_ACCESS_GRANT)
                        .set(DATASET_ACCESS_GRANT.DATASET_ID, ds)
                        .set(DATASET_ACCESS_GRANT.USER_ID, other)
                        .set(DATASET_ACCESS_GRANT.GRANTED_BY, creatorId)
                        .returning(DATASET_ACCESS_GRANT.ID)
                        .fetchSingle(DATASET_ACCESS_GRANT.ID)),
            () -> service.addGrant(ds, new AddAccessGrantRequest(other, null), caller.userId()));

    assertThat(out.secondBlocked()).as("두 번째 추가는 유니크 인덱스에서 대기해야 한다(경합 구간 통과 증거)").isTrue();
    assertThat(out.secondError()).isNull();
    assertThat(out.secondResult().id()).isEqualTo(winner.get());
    assertThat(out.secondResult().type()).isEqualTo("USER");
    assertThat(service.listGrants(ds)).hasSize(1);
    assertThat(auditCount(caller.userId(), "DATASET_ACCESS_GRANT_ADD")).isZero();
  }

  /** 정지(SUSPENDED) 멤버는 허용 목록에 넣을 수 없다 — 활성 멤버만. */
  @Test
  void addGrant_suspendedMember_isRejected() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long other = fx.createUser("dss_susp");
    users.add(other);
    dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", other);
    assertThatThrownBy(
            () -> service.addGrant(ds, new AddAccessGrantRequest(other, null), caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("GRANT_SUBJECT_INVALID");
  }

  /**
   * dataset_access_grant 의 user/role FK 는 테넌트 복합 FK 가 아니다 — 서비스가 막지 않으면 DB 는 다른 테넌트의 사용자·역할 id 를
   * 그대로 받는다. 그래서 서비스 검증 자체를 고정한다.
   */
  @Test
  void addGrant_otherTenantUserOrRole_isRejected() {
    long otherTenant = TenantRlsTestSupport.createActiveTenant(dsl, "dssx" + System.nanoTime());
    provisioning.provisionDefaults(otherTenant);
    long foreignUser = 0;
    try {
      String u = "dssx" + System.nanoTime() + "@example.com";
      foreignUser =
          TestUsers.createMember(
                  dsl, fixtureTransactionTemplate, encoder, u, u, "Password123", "x", otherTenant)
              .id();
      long foreignRole =
          inTenantFixture(
              otherTenant,
              () ->
                  dsl.select(Tables.ROLE.ID)
                      .from(Tables.ROLE)
                      .limit(1)
                      .fetchSingle(Tables.ROLE.ID));
      var caller = userWithLevel("기밀");
      long ds = dataset("기밀");
      final long fu = foreignUser;
      assertThatThrownBy(
              () -> service.addGrant(ds, new AddAccessGrantRequest(fu, null), caller.userId()))
          .extracting(this::codeOf)
          .isEqualTo("GRANT_SUBJECT_INVALID");
      assertThatThrownBy(
              () ->
                  service.addGrant(
                      ds, new AddAccessGrantRequest(null, foreignRole), caller.userId()))
          .extracting(this::codeOf)
          .isEqualTo("GRANT_SUBJECT_INVALID");
      assertThat(service.listGrants(ds)).isEmpty();
    } finally {
      TenantContext.set(DEFAULT_TEST_TENANT_ID);
      if (foreignUser != 0) {
        TestUsers.cleanup(dsl, fixtureTransactionTemplate, foreignUser, otherTenant);
      }
      TenantRlsTestSupport.deleteProvisionedTenantCascade(
          dsl, fixtureTransactionTemplate, otherTenant);
    }
  }

  /** 비활성화된 계정은 멤버십이 ACTIVE 여도 허용 목록에 넣을 수 없다(candidates() 와 같은 기준). */
  @Test
  void addGrant_deactivatedUser_isRejected() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long other = fx.createUser("dss_deact");
    users.add(other);
    dsl.update(Tables.USER)
        .set(Tables.USER.IS_ACTIVE, false)
        .where(Tables.USER.ID.eq(other))
        .execute();
    assertThatThrownBy(
            () -> service.addGrant(ds, new AddAccessGrantRequest(other, null), caller.userId()))
        .extracting(this::codeOf)
        .isEqualTo("GRANT_SUBJECT_INVALID");
  }

  /**
   * 테넌트 관리자가 admin_bypass 등급(허용 목록 필요)으로 올려도 목록이 비면 안 된다 — 우회로 "보인다"는 이유로 시드를 건너뛰면, 우회를 끄는 순간 고아가
   * 된다(스펙 §2.4).
   */
  @Test
  void changeToAllowlistLevelWithAdminBypass_stillSeedsTenantAdminCaller() {
    var base = userWithLevel("기밀");
    var admin =
        new Clearance(
            base.userId(), base.tenantId(), base.rank(), base.roleIds(), true, base.permissions());
    long ds = dataset("내부");
    long level = fx.levelId("기밀");
    fx.setLevelFlags(level, true, true);
    try {
      service.changeLevel(ds, new ChangeDatasetLevelRequest(level, null), admin);
    } finally {
      fx.setLevelFlags(level, true, false);
    }
    List<Long> grantedUsers =
        inTenantFixture(
            () ->
                dsl.select(DATASET_ACCESS_GRANT.USER_ID)
                    .from(DATASET_ACCESS_GRANT)
                    .where(DATASET_ACCESS_GRANT.DATASET_ID.eq(ds))
                    .fetch(DATASET_ACCESS_GRANT.USER_ID));
    assertThat(grantedUsers).containsExactly(admin.userId());
  }

  /** 후보 조회는 다른 테넌트의 사용자·역할을 내지 않는다(membership 은 RLS 없는 전역 테이블이라 tenant_id 술어가 유일한 방벽). */
  @Test
  void candidates_excludesOtherTenantUsersAndRoles() {
    long otherTenant = TenantRlsTestSupport.createActiveTenant(dsl, "dssc" + System.nanoTime());
    provisioning.provisionDefaults(otherTenant);
    long foreignUser = 0;
    try {
      String u = "dssc" + System.nanoTime() + "@example.com";
      foreignUser =
          TestUsers.createMember(
                  dsl, fixtureTransactionTemplate, encoder, u, u, "Password123", "x", otherTenant)
              .id();
      long foreignRole =
          inTenantFixture(
              otherTenant,
              () ->
                  dsl.select(Tables.ROLE.ID)
                      .from(Tables.ROLE)
                      .limit(1)
                      .fetchSingle(Tables.ROLE.ID));
      long ds = dataset("내부");
      var res = inTenantFixture(() -> service.candidates(ds));
      assertThat(res.users()).extracting(c -> c.id()).doesNotContain(foreignUser);
      assertThat(res.roles()).extracting(c -> c.id()).doesNotContain(foreignRole);
      assertThat(res.users()).isNotEmpty();
    } finally {
      TenantContext.set(DEFAULT_TEST_TENANT_ID);
      if (foreignUser != 0) {
        TestUsers.cleanup(dsl, fixtureTransactionTemplate, foreignUser, otherTenant);
      }
      TenantRlsTestSupport.deleteProvisionedTenantCascade(
          dsl, fixtureTransactionTemplate, otherTenant);
    }
  }

  /** 후보 조회는 이 테넌트 활성 멤버·역할만 — 정지 멤버는 나오지 않는다. */
  @Test
  void candidates_listsOnlyActiveMembersOfThisTenant() {
    long active = fx.createUser("dss_cand");
    users.add(active);
    long suspended = fx.createUser("dss_candx");
    users.add(suspended);
    dsl.execute("update membership set status = 'SUSPENDED' where user_id = ?", suspended);
    long ds = dataset("내부");
    var res = inTenantFixture(() -> service.candidates(ds));
    assertThat(res.users()).extracting(u -> u.id()).contains(active).doesNotContain(suspended);
    assertThat(res.roles()).isNotEmpty();
  }

  /**
   * WD-292 — 역할 후보는 역할 열람 등급과 데이터셋 등급 충족 여부를 싣는다. 「기밀」 데이터셋에 「내부」 역할은 부족(false), 「기밀」 역할은 충족(true).
   * 부족한 역할도 후보에서 빠지지 않는다(등급을 올리기 전 미리 등록 허용).
   */
  @Test
  void candidates_roleCarriesClearanceAndSufficiency() {
    long ds = dataset("기밀");
    long low = fx.createRole("dss_low_" + System.nanoTime(), fx.levelId("내부"));
    roles.add(low);
    long high = fx.createRole("dss_high_" + System.nanoTime(), fx.levelId("기밀"));
    roles.add(high);
    var res = inTenantFixture(() -> service.candidates(ds));
    var lowC = res.roles().stream().filter(r -> r.id() == low).findFirst().orElseThrow();
    var highC = res.roles().stream().filter(r -> r.id() == high).findFirst().orElseThrow();
    assertThat(lowC.clearance().levelName()).isEqualTo("내부");
    assertThat(lowC.clearance().levelId()).isEqualTo(fx.levelId("내부"));
    assertThat(lowC.sufficientClearance()).isFalse();
    assertThat(highC.clearance().levelName()).isEqualTo("기밀");
    assertThat(highC.sufficientClearance()).isTrue();
  }

  /**
   * WD-292 — 사용자 후보의 등급은 유효 열람 등급(보유 역할 등급의 최댓값, 판정과 같은 기준)이다. USER(내부)만 → 내부·부족, USER + 기밀 역할 →
   * 기밀·충족, 역할 없음 → null·부족.
   */
  @Test
  void candidates_userCarriesEffectiveClearance() {
    long ds = dataset("기밀");
    long onlyUser = fx.createUser("dss_cu");
    users.add(onlyUser);
    long withHigh = fx.createUser("dss_ch");
    users.add(withHigh);
    long noRole = fx.createUser("dss_cn");
    users.add(noRole);
    long high = fx.createRole("dss_ch_r_" + System.nanoTime(), fx.levelId("기밀"));
    roles.add(high);
    fx.assignRole(withHigh, high);
    fx.removeUserRole(noRole);
    var res = inTenantFixture(() -> service.candidates(ds));
    var byId = res.users().stream().collect(java.util.stream.Collectors.toMap(u -> u.id(), u -> u));
    assertThat(byId.get(onlyUser).clearance().levelName()).isEqualTo("내부");
    assertThat(byId.get(onlyUser).sufficientClearance()).isFalse();
    assertThat(byId.get(withHigh).clearance().levelName()).isEqualTo("기밀");
    assertThat(byId.get(withHigh).sufficientClearance()).isTrue();
    assertThat(byId.get(noRole).clearance()).isNull();
    assertThat(byId.get(noRole).sufficientClearance()).isFalse();
  }

  /**
   * WD-292 — 허용 목록 항목은 대상 열람 등급과 효과 여부를 싣는다: 「기밀」 데이터셋의 USER(내부)만 가진 사용자 항목·내부 역할 항목은 false, 기밀 역할
   * 항목은 true. 추가 응답(addGrant)도 같은 필드를 갖는다.
   */
  @Test
  void listGrants_marksEntriesWithInsufficientClearance() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long highRole = roles.get(0); // userWithLevel 이 만든 기밀 역할
    long lowRole = fx.createRole("dss_lg_low_" + System.nanoTime(), fx.levelId("내부"));
    roles.add(lowRole);
    long lowUser = fx.createUser("dss_lg_u");
    users.add(lowUser);
    fx.grantRole(ds, highRole);
    fx.grantRole(ds, lowRole);
    var added = service.addGrant(ds, new AddAccessGrantRequest(lowUser, null), caller.userId());
    assertThat(added.subjectClearance().levelName()).isEqualTo("내부");
    assertThat(added.sufficientClearance()).isFalse();

    var grants = service.listGrants(ds);
    var bySubject =
        grants.stream()
            .collect(
                java.util.stream.Collectors.toMap(g -> g.type() + ":" + g.subjectId(), g -> g));
    assertThat(bySubject.get("ROLE:" + highRole).sufficientClearance()).isTrue();
    assertThat(bySubject.get("ROLE:" + highRole).subjectClearance().levelName()).isEqualTo("기밀");
    assertThat(bySubject.get("ROLE:" + lowRole).sufficientClearance()).isFalse();
    assertThat(bySubject.get("ROLE:" + lowRole).subjectClearance().levelName()).isEqualTo("내부");
    assertThat(bySubject.get("USER:" + lowUser).sufficientClearance()).isFalse();
    assertThat(bySubject.get("USER:" + lowUser).subjectClearance().rank())
        .isLessThan(bySubject.get("ROLE:" + highRole).subjectClearance().rank());
  }

  /**
   * 감사 행은 호출자 트랜잭션에 합류한다 — 바깥 트랜잭션이 롤백되면 허용 항목 추가와 감사가 함께 사라져야 한다(AuditLogService.log 는 자체 트랜잭션을 열지
   * 않고 AuditLogRepository 는 기본 REQUIRED 전파).
   */
  @Test
  void auditRowRollsBackWithBusinessChange() {
    var caller = userWithLevel("기밀");
    long ds = dataset("기밀");
    long other = fx.createUser("dss_rb");
    users.add(other);
    assertThatThrownBy(
            () ->
                TenantRlsTestSupport.runInTenantTransaction(
                    fixtureTransactionTemplate,
                    DEFAULT_TEST_TENANT_ID,
                    () -> {
                      service.addGrant(ds, new AddAccessGrantRequest(other, null), caller.userId());
                      throw new IllegalStateException("boom");
                    }))
        .isInstanceOf(IllegalStateException.class);
    assertThat(service.listGrants(ds)).isEmpty();
    assertThat(auditCount(caller.userId(), "DATASET_ACCESS_GRANT_ADD")).isZero();
  }

  @Autowired private DatasetAccessGrantRepository grantRepository;

  /** WD-30 좁히기 TC 공통 — 사용자 3명(a·b·c)과 실행 주체, 기밀 출력 데이터셋. */
  private long[] wd30Users() {
    long[] u = new long[4];
    for (int i = 0; i < 4; i++) {
      u[i] = fx.createUser("dss_wd30");
      users.add(u[i]);
    }
    return u;
  }

  /** 좁히기: 기존 목록이 있으면 기존 ∩ 시드 ∪ {실행 주체} — 시드에만 있는 사람(c)은 쓰기 전에 넣지 않는다. */
  @Test
  void narrow_intersectsExisting_andKeepsRunAs() {
    long[] u = wd30Users();
    long a = u[0], b = u[1], c = u[2], runAs = u[3];
    long out = dataset("기밀");
    fx.grantUser(out, a);
    fx.grantUser(out, b);
    var seed = Set.of(GrantSubject.user(b), GrantSubject.user(c), GrantSubject.user(runAs));
    inTenantFixture(() -> service.narrowPipelineOutputAllowlist(out, seed, runAs));
    assertThat(subjects(out))
        .containsExactlyInAnyOrder(GrantSubject.user(b), GrantSubject.user(runAs));
  }

  /** 기존 목록이 비었으면 시드 그대로(스펙 §4.5 — 빈 목록 고아 방지). */
  @Test
  void narrow_emptyExisting_takesSeed() {
    long[] u = wd30Users();
    long c = u[2], runAs = u[3];
    long out = dataset("기밀");
    var seed = Set.of(GrantSubject.user(c), GrantSubject.user(runAs));
    inTenantFixture(() -> service.narrowPipelineOutputAllowlist(out, seed, runAs));
    assertThat(subjects(out))
        .containsExactlyInAnyOrder(GrantSubject.user(c), GrantSubject.user(runAs));
  }

  /** 감사는 바뀐 항목만 — 같은 시드로 다시 맞추면 추가·삭제 감사가 늘지 않는다(실행마다 감사가 쌓이지 않게). */
  @Test
  void reset_auditsOnlyChangedEntries() {
    long[] u = wd30Users();
    long a = u[0], b = u[1], runAs = u[3];
    long out = dataset("기밀");
    fx.grantUser(out, a);
    var seed = Set.of(GrantSubject.user(b), GrantSubject.user(runAs));
    inTenantFixture(() -> service.resetPipelineOutputAllowlist(out, seed, runAs, null));
    assertThat(subjects(out))
        .containsExactlyInAnyOrder(GrantSubject.user(b), GrantSubject.user(runAs));
    // a 제거 1 + b·runAs 추가 2.
    assertThat(auditCount(runAs, "DATASET_ACCESS_GRANT_REMOVE")).isEqualTo(1);
    assertThat(auditCount(runAs, "DATASET_ACCESS_GRANT_ADD")).isEqualTo(2);
    inTenantFixture(() -> service.resetPipelineOutputAllowlist(out, seed, runAs, null));
    assertThat(auditCount(runAs, "DATASET_ACCESS_GRANT_REMOVE")).isEqualTo(1);
    assertThat(auditCount(runAs, "DATASET_ACCESS_GRANT_ADD")).isEqualTo(2);
  }

  private Set<GrantSubject> subjects(long datasetId) {
    return inTenantFixture(
        () -> grantRepository.findSubjects(List.of(datasetId)).getOrDefault(datasetId, Set.of()));
  }
}
