package com.smartfirehub.securitylevel;

import static com.smartfirehub.jooq.Tables.ROLE;
import static com.smartfirehub.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository;
import com.smartfirehub.securitylevel.service.DatasetViewerService;
import com.smartfirehub.securitylevel.service.DatasetViewerService.ViewerAssumption;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 허용 목록 열람자 판정(WD-1410) — 항목이 있어도 실제로 볼 수 있는 사람이 0명이면 고아라는 규칙을 가정(항목 제거·역할 등급 변경·역할 삭제)별로 고정한다.
 *
 * <p>데이터셋 등급 「기밀」은 V133 시드에서 허용 목록 필수(admin_bypass 꺼짐)이고, 「내부」는 허용 목록 필수가 아니다.
 */
class DatasetViewerServiceTest extends IntegrationTestBase {

  @Autowired protected DSLContext dsl;
  @Autowired protected PasswordEncoder encoder;
  @Autowired protected DatasetViewerService service;
  @Autowired protected DatasetAccessGrantRepository grantRepository;

  protected SecurityFixture fx;
  protected final List<Long> datasets = new ArrayList<>();
  protected final List<Long> users = new ArrayList<>();
  protected final List<Long> roles = new ArrayList<>();
  protected long creatorId;

  @BeforeEach
  void baseSetUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    creatorId = fx.createUser("dvs_creator");
    users.add(creatorId);
  }

  @AfterEach
  void baseTearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasets.forEach(fx::deleteDatasetRow);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  private long dataset(String level) {
    long id = fx.createDatasetRow("dvs_" + System.nanoTime(), fx.levelId(level), creatorId);
    datasets.add(id);
    return id;
  }

  /** 주어진 등급 자격의 역할(권한 없음). */
  private long role(String level) {
    long id = fx.createRole("dvs_r_" + System.nanoTime(), fx.levelId(level));
    roles.add(id);
    return id;
  }

  /** 기본 USER 역할을 뗀 사용자 — 자격이 지정한 역할로만 정해진다. */
  private long user(long... roleIds) {
    long uid = fx.createUser("dvs_u");
    users.add(uid);
    fx.removeUserRole(uid);
    for (long r : roleIds) {
      fx.assignRole(uid, r);
    }
    return uid;
  }

  private long grantIdOfUser(long datasetId, long userId) {
    return grantRepository.findByDataset(datasetId).stream()
        .filter(g -> g.userId() != null && g.userId() == userId)
        .findFirst()
        .orElseThrow()
        .id();
  }

  @Test
  void hasViewer_emptyRoleEntry_isNotAViewer() {
    long secret = role("기밀");
    long a = user(secret);
    long empty = role("기밀"); // 구성원 0명인 역할
    long ds = dataset("기밀");
    fx.grantUser(ds, a);
    fx.grantRole(ds, empty);

    assertThat(service.hasViewer(ds, ViewerAssumption.none())).isTrue();
    assertThat(service.hasViewer(ds, ViewerAssumption.withoutGrant(grantIdOfUser(ds, a))))
        .isFalse();
  }

  /** 항목 제거 판정(WD-1410 리뷰 후속) — 한 스냅샷으로 「지금 있음 + 제거 뒤 없음」일 때만 true. */
  @Test
  void removalOrphans_onlyWhenRemovalMakesNewOrphan() {
    long secret = role("기밀");
    long a = user(secret);
    long b = user(secret);
    long empty = role("기밀"); // 구성원 0명인 역할
    long ds = dataset("기밀");
    fx.grantUser(ds, a);
    fx.grantRole(ds, empty);
    long grantA = grantIdOfUser(ds, a);

    // a 가 유일한 열람자 — 빼면 새 고아
    assertThat(service.removalOrphans(ds, grantA)).isTrue();

    // 다른 열람자 b 가 있으면 a 를 빼도 고아가 아니다
    fx.grantUser(ds, b);
    assertThat(service.removalOrphans(ds, grantA)).isFalse();
  }

  /** 항목 제거 판정은 hasViewer 두 번 판정과 같다 — ADMIN 우회 등급·직접 항목과 역할 항목을 함께 가진 사용자. */
  @Test
  void removalOrphans_matchesHasViewerPair_adminBypassAndDualGrant() {
    long secretLevel = fx.levelId("기밀");
    long secret = role("기밀");
    long a = user(secret);
    long dual = user(secret);
    long adminRoleId =
        inTenantFixture(
            () ->
                dsl.select(ROLE.ID)
                    .from(ROLE)
                    .where(ROLE.NAME.eq("ADMIN").and(ROLE.IS_SYSTEM.isTrue()))
                    .fetchSingle(ROLE.ID));
    user(adminRoleId);
    long ds = dataset("기밀");
    fx.grantUser(ds, a);
    long grantA = grantIdOfUser(ds, a);

    // ADMIN 우회가 켜지면 시스템 ADMIN 이 남아 a 를 빼도 고아가 아니다 — hasViewer 두 번 판정과 같은 답.
    fx.setLevelFlags(secretLevel, true, true);
    try {
      assertThat(service.removalOrphans(ds, grantA))
          .isEqualTo(
              !service.hasViewer(ds, ViewerAssumption.withoutGrant(grantA))
                  && service.hasViewer(ds, ViewerAssumption.none()))
          .isFalse();
    } finally {
      fx.setLevelFlags(secretLevel, true, false); // V133 시드값으로 원복
    }

    // dual 은 직접 항목과 역할 항목을 함께 가진다 — 직접 항목만 빼도 역할 항목으로 계속 본다.
    long ds2 = dataset("기밀");
    fx.grantUser(ds2, dual);
    fx.grantRole(ds2, secret);
    long grantDual = grantIdOfUser(ds2, dual);
    assertThat(service.removalOrphans(ds2, grantDual))
        .isEqualTo(
            !service.hasViewer(ds2, ViewerAssumption.withoutGrant(grantDual))
                && service.hasViewer(ds2, ViewerAssumption.none()))
        .isFalse();
  }

  /** 이미 열람자가 없는(고아) 데이터셋의 정리 삭제는 이번 제거 탓이 아니라 false. 허용 목록 필수가 아니면 항상 false. */
  @Test
  void removalOrphans_alreadyOrphanOrNotAllowlist_isFalse() {
    long empty = role("기밀");
    long other = role("기밀");
    long ds = dataset("기밀");
    fx.grantRole(ds, empty);
    fx.grantRole(ds, other);
    long grantId = grantRepository.findByDataset(ds).get(0).id();
    assertThat(service.removalOrphans(ds, grantId)).isFalse();

    long plain = dataset("내부");
    assertThat(service.removalOrphans(plain, 0L)).isFalse();
  }

  @Test
  void hasViewer_roleMemberWithLowRoleButOtherTopRole_isViewer() {
    long secret = role("기밀");
    long a = user(secret);
    long low = role("내부");
    user(low, secret); // 구성원 M — 항목 역할은 내부 등급이지만 다른 기밀 역할이 있다
    long ds = dataset("기밀");
    fx.grantUser(ds, a);
    fx.grantRole(ds, low);

    assertThat(service.hasViewer(ds, ViewerAssumption.withoutGrant(grantIdOfUser(ds, a)))).isTrue();
  }

  @Test
  void hasViewer_inactiveUserEntry_isNotAViewer() {
    long secret = role("기밀");
    long a = user(secret);
    long b = user(secret);
    inTenantFixture(
        () -> dsl.update(USER).set(USER.IS_ACTIVE, false).where(USER.ID.eq(b)).execute());
    long ds = dataset("기밀");
    fx.grantUser(ds, a);
    fx.grantUser(ds, b);

    assertThat(service.hasViewer(ds, ViewerAssumption.withoutGrant(grantIdOfUser(ds, a))))
        .isFalse();
  }

  @Test
  void hasViewer_adminBypassLevel_countsSystemAdmin() {
    long secretLevel = fx.levelId("기밀");
    long secret = role("기밀");
    long a = user(secret);
    long adminRoleId =
        inTenantFixture(
            () ->
                dsl.select(ROLE.ID)
                    .from(ROLE)
                    .where(ROLE.NAME.eq("ADMIN").and(ROLE.IS_SYSTEM.isTrue()))
                    .fetchSingle(ROLE.ID));
    user(adminRoleId); // 시스템 ADMIN 사용자
    long ds = dataset("기밀");
    fx.grantUser(ds, a);
    long grantId = grantIdOfUser(ds, a);

    // 우회가 꺼져 있으면 시스템 ADMIN 도 항목이 없으면 열람자가 아니다.
    assertThat(service.hasViewer(ds, ViewerAssumption.withoutGrant(grantId))).isFalse();
    fx.setLevelFlags(secretLevel, true, true);
    try {
      assertThat(service.hasViewer(ds, ViewerAssumption.withoutGrant(grantId))).isTrue();
    } finally {
      fx.setLevelFlags(secretLevel, true, false); // V133 시드값으로 원복
    }
  }

  @Test
  void hasViewer_notAllowlistLevel_alwaysTrue() {
    long ds = dataset("내부");
    assertThat(service.hasViewer(ds, ViewerAssumption.none())).isTrue();
  }

  @Test
  void hasViewer_roleRemoved_dropsRoleRowsAndItsGrants() {
    long secret = role("기밀");
    long m = user(secret);
    long onlyRoleDs = dataset("기밀");
    fx.grantRole(onlyRoleDs, secret);
    // 직접 항목이 있어도 그 사용자의 자격이 그 역할뿐이면 역할 삭제로 자격이 사라진다.
    long directDs = dataset("기밀");
    fx.grantUser(directDs, m);

    assertThat(service.hasViewer(onlyRoleDs, ViewerAssumption.none())).isTrue();
    assertThat(service.hasViewer(onlyRoleDs, ViewerAssumption.roleRemoved(secret))).isFalse();
    assertThat(service.hasViewer(directDs, ViewerAssumption.none())).isTrue();
    assertThat(service.hasViewer(directDs, ViewerAssumption.roleRemoved(secret))).isFalse();
  }

  @Test
  void hasViewer_roleLevelAssumption_overridesRank() {
    long secret = role("기밀");
    long m = user(secret);
    long ds = dataset("기밀");
    fx.grantUser(ds, m);

    assertThat(service.hasViewer(ds, ViewerAssumption.none())).isTrue();
    assertThat(service.hasViewer(ds, ViewerAssumption.roleLevel(secret, fx.levelId("내부"))))
        .isFalse();
    assertThat(service.hasViewer(ds, ViewerAssumption.roleLevel(secret, fx.levelId("기밀"))))
        .isTrue();
  }

  @Test
  void lockAffectedDatasets_includesMemberAndOtherRolePaths() {
    long r = role("기밀");
    long r2 = role("기밀");
    long m = user(r, r2);
    long x = user(role("기밀"));
    long viaRole = dataset("기밀");
    fx.grantRole(viaRole, r);
    long viaMember = dataset("기밀");
    fx.grantUser(viaMember, m);
    long viaOtherRole = dataset("기밀");
    fx.grantRole(viaOtherRole, r2);
    long unrelated = dataset("기밀");
    fx.grantUser(unrelated, x);
    // 허용 목록 필수가 아닌 등급도 잠근다 — 동시에 허용 목록 필수 등급으로 올라가는 중일 수 있다(등급 무관 잠금).
    long notAllowlist = dataset("내부");
    fx.grantRole(notAllowlist, r);

    List<Long> locked = service.lockAffectedDatasets(r);

    assertThat(locked).containsExactly(viaRole, viaMember, viaOtherRole, notAllowlist);
  }

  @Test
  void countOrphaned_skipsAlreadyOrphan() {
    long secret = role("기밀");
    user(secret); // 항목 역할 secret 의 구성원
    long alreadyOrphan = dataset("기밀"); // 항목 0 — 이미 열람자 0명
    long becomesOrphan = dataset("기밀");
    fx.grantRole(becomesOrphan, secret);
    long stillViewable = dataset("기밀");
    fx.grantUser(stillViewable, user(role("기밀")));
    long notAllowlist = dataset("내부");

    int n =
        service.countOrphaned(
            List.of(alreadyOrphan, becomesOrphan, stillViewable, notAllowlist),
            ViewerAssumption.roleRemoved(secret));

    assertThat(n).isEqualTo(1);
  }

  /**
   * 역할 삭제로 막히는 데이터셋 = (새로 열람자 0명) ∪ (이 역할이 마지막 항목). 열람자는 남지만 다른 항목이 있는 데이터셋·일반 등급은 막지 않고, 두 조건을 모두
   * 만족하는 데이터셋은 한 번만 센다.
   */
  @Test
  void findBlockedByRoleDeletion_unionOfNewOrphanAndLastEntry() {
    long r = role("기밀");
    long m = user(r);
    long r2 = role("내부");
    long m2 = user(r, r2); // r 의 기밀 자격으로 r2 항목 데이터셋을 본다
    long viewer = user(role("기밀"));
    long empty = role("기밀"); // 구성원 0명

    long soleBoth = dataset("기밀"); // r 이 유일 항목 + 삭제로 열람자도 사라진다(한 번만 센다)
    fx.grantRole(soleBoth, r);
    long otherViewer = dataset("기밀"); // 다른 열람자가 남는다
    fx.grantRole(otherViewer, r);
    fx.grantUser(otherViewer, viewer);
    long viaOtherRole = dataset("기밀"); // r 은 항목이 아니지만 구성원의 기밀 자격이 r 에서 온다
    fx.grantRole(viaOtherRole, r2);
    long withEmptyRole = dataset("기밀"); // 구성원 0명 역할 항목이 같이 있어도 r 을 지우면 열람자가 사라진다
    fx.grantRole(withEmptyRole, r);
    fx.grantRole(withEmptyRole, empty);
    long general = dataset("내부"); // 일반 등급 — 항상 열람 가능
    fx.grantRole(general, r);

    Set<Long> ids = Set.of(soleBoth, otherViewer, viaOtherRole, withEmptyRole, general);
    assertThat(service.findBlockedByRoleDeletion(ids, r))
        .containsExactlyInAnyOrder(soleBoth, viaOtherRole, withEmptyRole);
    assertThat(m).isNotEqualTo(m2);
  }

  /** 이미 열람자 0명이어도 이 역할이 유일한 항목이면 막는다 — 다른 항목이 있으면(이미 고아여도) 막지 않는다. */
  @Test
  void findBlockedByRoleDeletion_alreadyOrphan_blocksOnlyWhenLastEntry() {
    long low = role("민감"); // 민감 자격 구성원은 기밀을 못 본다
    user(low);
    long other = role("기밀"); // 구성원 0명
    long soleOrphan = dataset("기밀");
    fx.grantRole(soleOrphan, low);
    long notSoleOrphan = dataset("기밀");
    fx.grantRole(notSoleOrphan, low);
    fx.grantRole(notSoleOrphan, other);
    assertThat(service.hasViewer(soleOrphan, ViewerAssumption.none())).isFalse();
    assertThat(service.hasViewer(notSoleOrphan, ViewerAssumption.none())).isFalse();

    assertThat(service.findBlockedByRoleDeletion(List.of(soleOrphan, notSoleOrphan), low))
        .containsExactly(soleOrphan);
    assertThat(service.findBlockedByRoleDeletion(List.of(), low)).isEmpty();
  }

  /**
   * 배치 판정(countOrphaned)이 데이터셋마다 단일 경로(hasViewer)로 판정한 결과와 같다 — 일반 등급 다수 + 허용 목록 필수 몇 개가 섞인 영향 집합에서
   * 역할 삭제·등급 낮추기 두 가정 모두.
   */
  @Test
  void countOrphaned_batchMatchesPerDatasetJudgement_withManyGeneralLevelDatasets() {
    long secret = role("기밀");
    long m = user(secret);
    long v = user(role("기밀"));
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < 12; i++) { // 일반 등급 다수 — 판정에서 빠져야 한다
      long d = dataset("내부");
      fx.grantRole(d, secret);
      ids.add(d);
    }
    long viaRole = dataset("기밀");
    fx.grantRole(viaRole, secret);
    long viaUser = dataset("기밀");
    fx.grantUser(viaUser, m);
    long stays = dataset("기밀");
    fx.grantRole(stays, secret);
    fx.grantUser(stays, v);
    long alreadyOrphan = dataset("기밀");
    ids.addAll(List.of(viaRole, viaUser, stays, alreadyOrphan));

    for (ViewerAssumption a :
        List.of(
            ViewerAssumption.roleRemoved(secret),
            ViewerAssumption.roleLevel(secret, fx.levelId("내부")),
            ViewerAssumption.roleLevel(secret, fx.levelId("기밀")),
            ViewerAssumption.none())) {
      long expected =
          ids.stream()
              .filter(
                  id -> !service.hasViewer(id, a) && service.hasViewer(id, ViewerAssumption.none()))
              .count();
      assertThat(service.countOrphaned(ids, a)).as(a.toString()).isEqualTo((int) expected);
    }
    assertThat(service.countOrphaned(ids, ViewerAssumption.roleRemoved(secret))).isEqualTo(2);
  }
}
