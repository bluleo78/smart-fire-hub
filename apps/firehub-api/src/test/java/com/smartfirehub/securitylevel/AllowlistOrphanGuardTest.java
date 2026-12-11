package com.smartfirehub.securitylevel;

import static com.smartfirehub.jooq.Tables.DATASET;
import static com.smartfirehub.jooq.Tables.DATASET_ACCESS_GRANT;
import static com.smartfirehub.jooq.Tables.ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.platform.service.PlatformAccountService;
import com.smartfirehub.role.service.RoleService;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.dto.ChangeDatasetLevelRequest;
import com.smartfirehub.securitylevel.service.DatasetSecurityService;
import com.smartfirehub.securitylevel.service.DatasetViewerService;
import com.smartfirehub.securitylevel.service.DatasetViewerService.ViewerAssumption;
import com.smartfirehub.securitylevel.service.RoleClearanceService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.user.service.UserService;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * WD-1410 — 역할 삭제·역할 열람 등급 낮추기가 허용 목록 데이터셋의 열람자를 0명으로 만들지 못하게 막는 규칙(기준 6·7·8·8-1·8-2)과, 항목 제거와의
 * 동시성(기준 9·9-1), 사용자 경로(역할 변경·멤버 제거·계정 비활성화)는 막지 않는다는 회귀(기준 10).
 *
 * <p>열람자는 항목 개수가 아니라 실제 열람 판정({@code DatasetViewerService})으로 센다 — 구성원 0명인 역할 항목은 열람자가 아니다. 모든 호출자는
 * 시스템 ADMIN 사용자로 둬 범위(403) 판정을 비키고 이번 규칙만 본다. 기밀 등급은 허용 목록 필수(V133 시드)·ADMIN 우회 없음이다.
 */
class AllowlistOrphanGuardTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private RoleService roleService;
  @Autowired private RoleClearanceService clearanceService;
  @Autowired private DatasetSecurityService datasetSecurityService;
  @Autowired private DatasetViewerService viewerService;
  @Autowired private ClearanceResolver clearanceResolver;
  @Autowired private UserService userService;
  @Autowired private PlatformAccountService platformAccountService;

  private SecurityFixture fx;
  private final List<Long> datasets = new ArrayList<>();
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private long adminUser;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    adminUser = newUser();
    fx.assignRole(adminUser, adminRoleId());
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasets.forEach(fx::deleteDatasetRow);
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  private long adminRoleId() {
    return inTenantFixture(
        () -> dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchSingle(ROLE.ID));
  }

  /** 기본 USER 역할을 뗀 사용자 — 자격이 지정한 역할로만 정해진다. */
  private long newUser() {
    long uid = fx.createUser("aog_u");
    users.add(uid);
    fx.removeUserRole(uid);
    return uid;
  }

  private long newRole(String level) {
    long rid = fx.createRole("aog_r_" + System.nanoTime(), fx.levelId(level));
    roles.add(rid);
    return rid;
  }

  private long newDataset(String level) {
    long id = fx.createDatasetRow("aog_" + System.nanoTime(), fx.levelId(level), adminUser);
    datasets.add(id);
    return id;
  }

  /** 지정 역할만 가진 사용자. */
  private long memberOf(long... roleIds) {
    long uid = newUser();
    for (long r : roleIds) {
      fx.assignRole(uid, r);
    }
    return uid;
  }

  private Clearance caller() {
    return clearanceResolver.resolve(adminUser);
  }

  private long levelOf(long roleId) {
    return inTenantFixture(
        () ->
            dsl.select(ROLE.MAX_SECURITY_LEVEL_ID)
                .from(ROLE)
                .where(ROLE.ID.eq(roleId))
                .fetchSingle(ROLE.MAX_SECURITY_LEVEL_ID));
  }

  private boolean roleExists(long roleId) {
    return inTenantFixture(() -> dsl.fetchExists(ROLE, ROLE.ID.eq(roleId)));
  }

  private long grantIdOfUser(long datasetId, long userId) {
    return inTenantFixture(
        () ->
            dsl.select(DATASET_ACCESS_GRANT.ID)
                .from(DATASET_ACCESS_GRANT)
                .where(
                    DATASET_ACCESS_GRANT
                        .DATASET_ID
                        .eq(datasetId)
                        .and(DATASET_ACCESS_GRANT.USER_ID.eq(userId)))
                .fetchSingle(DATASET_ACCESS_GRANT.ID));
  }

  private long datasetLevelOf(long datasetId) {
    return inTenantFixture(
        () ->
            dsl.select(DATASET.SECURITY_LEVEL_ID)
                .from(DATASET)
                .where(DATASET.ID.eq(datasetId))
                .fetchSingle(DATASET.SECURITY_LEVEL_ID));
  }

  private int grantCount(long datasetId) {
    return inTenantFixture(
        () -> dsl.fetchCount(DATASET_ACCESS_GRANT, DATASET_ACCESS_GRANT.DATASET_ID.eq(datasetId)));
  }

  private static String codeOf(Throwable e) {
    return ((CodedApiException) e).code();
  }

  /** 기준 6 — 이 역할이 데이터셋의 유일한 열람 경로이면 등급을 낮출 수 없다. 거부 문구에 개수가 있고 역할 등급은 그대로다. */
  @Test
  void lowerRoleClearance_soleViewingRole_isRejected() {
    long r = newRole("기밀");
    memberOf(r);
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);

    assertThatThrownBy(() -> clearanceService.set(r, fx.levelId("민감"), caller()))
        .isInstanceOf(CodedApiException.class)
        .satisfies(e -> assertThat(codeOf(e)).isEqualTo("ROLE_CLEARANCE_ORPHANS_ALLOWLIST"))
        .hasMessage(
            "이 역할의 등급을 낮추면 열람할 수 있는 사람이 없어지는 허용 목록 데이터셋이 1개 있습니다. 먼저 그 데이터셋의 허용 목록에 다른 대상을 추가하세요.");
    assertThat(levelOf(r)).isEqualTo(fx.levelId("기밀"));
  }

  /** 기준 7 — 다른 열람자가 남으면 낮출 수 있다. 올리기·같은 등급은 이 검사를 하지 않는다. */
  @Test
  void lowerRoleClearance_otherViewerExists_ok() {
    long r = newRole("기밀");
    memberOf(r);
    long other = memberOf(newRole("기밀"));
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);
    fx.grantUser(ds, other);

    clearanceService.set(r, fx.levelId("민감"), caller());
    assertThat(levelOf(r)).isEqualTo(fx.levelId("민감"));

    // 올리기 — 열람자가 늘 뿐이라 검사하지 않는다.
    clearanceService.set(r, fx.levelId("기밀"), caller());
    assertThat(levelOf(r)).isEqualTo(fx.levelId("기밀"));

    // 같은 등급 — 바뀌는 것이 없어 검사하지 않는다(이 역할이 유일한 열람 경로인 데이터셋이 있어도 통과).
    long sole = newRole("기밀");
    memberOf(sole);
    long soleDs = newDataset("기밀");
    fx.grantRole(soleDs, sole);
    clearanceService.set(sole, fx.levelId("기밀"), caller());
    assertThat(levelOf(sole)).isEqualTo(fx.levelId("기밀"));
  }

  /** 기준 8 — 구성원 0명인 역할 항목이 함께 있어도(개수로는 2개) 열람자는 이 역할 구성원뿐이라 삭제는 거부된다. 역할은 남는다. */
  @Test
  void deleteRole_soleViewingRole_isRejectedEvenWithEmptyRoleEntry() {
    long r = newRole("기밀");
    memberOf(r);
    long emptyRole = newRole("기밀");
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);
    fx.grantRole(ds, emptyRole);

    assertThatThrownBy(() -> roleService.deleteRole(r, adminUser))
        .isInstanceOf(CodedApiException.class)
        .satisfies(e -> assertThat(codeOf(e)).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY"))
        .hasMessage(DELETE_BLOCKED_MESSAGE_1);
    assertThat(roleExists(r)).isTrue();
    assertThat(grantCount(ds)).isEqualTo(2);
  }

  /**
   * 기준 8-1 — 허용 목록에는 구성원 M 의 다른 역할 R2(내부)만 올라 있고 M 의 기밀 자격은 R 로만 온다. R 은 항목이 아닌데도 R 을 낮추거나 지우면 M 이
   * 기밀을 못 봐 열람자가 사라지므로 둘 다 거부돼야 한다.
   */
  @Test
  void otherRolePath_lowerAndDelete_areRejected() {
    long r = newRole("기밀");
    long r2 = newRole("내부");
    memberOf(r, r2);
    long ds = newDataset("기밀");
    fx.grantRole(ds, r2);

    assertThatThrownBy(() -> clearanceService.set(r, fx.levelId("내부"), caller()))
        .satisfies(e -> assertThat(codeOf(e)).isEqualTo("ROLE_CLEARANCE_ORPHANS_ALLOWLIST"));
    assertThat(levelOf(r)).isEqualTo(fx.levelId("기밀"));

    assertThatThrownBy(() -> roleService.deleteRole(r, adminUser))
        .satisfies(e -> assertThat(codeOf(e)).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY"));
    assertThat(roleExists(r)).isTrue();
  }

  private static final String DELETE_BLOCKED_MESSAGE_1 =
      "이 역할을 지우면 열람할 수 있는 사람이 없어지거나 허용 목록이 비는 데이터셋이 1개 있어 삭제할 수 없습니다. 먼저 허용 목록에 열람할 수 있는 다른 항목을 추가하세요.";

  /**
   * 기준 8-2 — 이미 열람자가 없는(고아) 데이터셋은 이번 변경 탓이 아니므로 역할 등급 낮추기를 막지 않는다. 역할 삭제는 R 이 허용 목록의 유일한 항목이면 막는다(리뷰 수정 —
   * 삭제의 CASCADE 가 마지막 항목을 지워 허용 목록을 비우므로 removeGrant 의 ALLOWLIST_LAST_ENTRY 불변식과 같다. 이 PR 이전에도 409 였다).
   */
  @Test
  void alreadyOrphanDataset_doesNotBlockLowering_butBlocksDeletingTheSoleEntry() {
    // 민감 자격 구성원은 기밀을 못 본다 — 데이터셋은 처음부터 열람자가 0명.
    long r = newRole("민감");
    memberOf(r);
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isFalse();

    clearanceService.set(r, fx.levelId("공개"), caller());
    assertThat(levelOf(r)).isEqualTo(fx.levelId("공개"));

    assertThatThrownBy(() -> roleService.deleteRole(r, adminUser))
        .isInstanceOf(CodedApiException.class)
        .satisfies(e -> assertThat(codeOf(e)).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY"))
        .hasMessage(DELETE_BLOCKED_MESSAGE_1);
    assertThat(roleExists(r)).isTrue();
    assertThat(grantCount(ds)).isEqualTo(1);
  }

  /** 리뷰 1번 — 구성원 0명인 역할 R 이 허용 목록 필수 데이터셋의 유일한 항목이면(이미 고아) 삭제는 409, 허용 목록은 그대로. 등급 낮추기는 막지 않는다. */
  @Test
  void deleteRole_memberlessSoleEntry_isRejected_whileLoweringIsNot() {
    long r = newRole("기밀"); // 구성원 0명
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isFalse();

    clearanceService.set(r, fx.levelId("민감"), caller());
    assertThat(levelOf(r)).isEqualTo(fx.levelId("민감"));

    assertThatThrownBy(() -> roleService.deleteRole(r, adminUser))
        .isInstanceOf(CodedApiException.class)
        .satisfies(e -> assertThat(codeOf(e)).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY"))
        .hasMessage(DELETE_BLOCKED_MESSAGE_1);
    assertThat(roleExists(r)).isTrue();
    assertThat(grantCount(ds)).isEqualTo(1);
  }

  /** 리뷰 1번 — R 이 마지막 항목이 아니면(다른 항목이 있어 이미 고아여도) 열람자를 새로 줄이지 않는 삭제는 통과한다(204). */
  @Test
  void deleteRole_notLastEntry_alreadyOrphan_passes() {
    long r = newRole("기밀"); // 구성원 0명
    long other = newRole("기밀"); // 구성원 0명 — 다른 항목
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);
    fx.grantRole(ds, other);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isFalse();

    roleService.deleteRole(r, adminUser);

    assertThat(roleExists(r)).isFalse();
    assertThat(grantCount(ds)).isEqualTo(1);
  }

  /** 기준 10 — 사용자 경로(역할 변경·멤버 제거·계정 비활성화)는 열람자가 0명이 돼도 이전처럼 성공한다(이번 이슈는 이 경로를 막지 않는다). */
  @Test
  void userRoleChange_memberRemoval_deactivate_stillSucceed_whenOrphaning() {
    long r = newRole("기밀");
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);

    // 역할 변경 — 유일한 열람자의 역할을 모두 뺀다.
    long m1 = memberOf(r);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isTrue();
    userService.setUserRoles(m1, List.of(), adminUser);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isFalse();

    // 멤버 제거.
    long m2 = memberOf(r);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isTrue();
    userService.removeMember(m2, adminUser);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isFalse();

    // 계정 비활성화(플랫폼 운영자 평면).
    long m3 = memberOf(r);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isTrue();
    platformAccountService.deactivate(m3, adminUser);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isFalse();
  }

  /**
   * 기준 9 — 열람자가 두 명(사용자 항목 U, 역할 R 의 구성원 M)인 데이터셋에서 U 항목 제거(tx1)와 R 등급 낮추기(tx2)가 동시에 진행돼도 열람자가 0명이
   * 되면 안 된다. tx1 이 제거를 끝내고 커밋 전에 멈춘 사이 tx2 가 시작한다 — tx2 는 영향 데이터셋 행 잠금에서 대기해야 하고(잠금이 없으면 대기 없이 U 가
   * 아직 있다고 보고 통과해 둘 다 성공한다), tx1 커밋 뒤 M 이 유일한 열람자임을 보고 거부돼야 한다.
   */
  @Test
  void concurrentGrantRemovalAndRoleLowering_keepsAViewer() throws Exception {
    long r = newRole("기밀");
    memberOf(r);
    long u = memberOf(newRole("기밀"));
    long ds = newDataset("기밀");
    fx.grantRole(ds, r);
    fx.grantUser(ds, u);
    long userGrant = grantIdOfUser(ds, u);
    Clearance caller = caller();
    long toLevel = fx.levelId("민감");

    var out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> datasetSecurityService.removeGrant(ds, userGrant, adminUser),
            () -> {
              clearanceService.set(r, toLevel, caller);
              return null;
            });

    assertThat(out.secondBlocked()).as("등급 낮추기는 항목 제거 커밋 전까지 데이터셋 행 잠금에서 대기해야 한다").isTrue();
    assertThat(out.secondError()).isInstanceOf(CodedApiException.class);
    assertThat(codeOf(out.secondError())).isEqualTo("ROLE_CLEARANCE_ORPHANS_ALLOWLIST");
    assertThat(levelOf(r)).isEqualTo(fx.levelId("기밀"));
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isTrue();
  }

  /**
   * 기준 9-1 — 허용 목록에는 M 의 다른 역할 R2 와 사용자 항목 U 가 있고 M 의 기밀 자격은 R 로만 온다. U 항목 제거(tx1)와 R 삭제(tx2)가 동시에
   * 진행돼도 열람자가 0명이 되면 안 된다. R 은 항목이 아니라 R 의 항목 걸린 데이터셋만 잠그면 이 경로를 놓친다 — 구성원 M 의 다른 역할 R2 가 걸린 데이터셋까지
   * 잠가야 tx2 가 대기한다.
   */
  @Test
  void concurrentGrantRemovalAndRoleDelete_viaOtherRolePath_keepsAViewer() throws Exception {
    long r = newRole("기밀");
    long r2 = newRole("내부");
    memberOf(r, r2);
    long u = memberOf(newRole("기밀"));
    long ds = newDataset("기밀");
    fx.grantRole(ds, r2);
    fx.grantUser(ds, u);
    long userGrant = grantIdOfUser(ds, u);

    var out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> datasetSecurityService.removeGrant(ds, userGrant, adminUser),
            () -> {
              roleService.deleteRole(r, adminUser);
              return null;
            });

    assertThat(out.secondBlocked()).as("역할 삭제는 항목 제거 커밋 전까지 데이터셋 행 잠금에서 대기해야 한다").isTrue();
    assertThat(out.secondError()).isInstanceOf(CodedApiException.class);
    assertThat(codeOf(out.secondError())).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY");
    assertThat(roleExists(r)).isTrue();
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isTrue();
  }

  /**
   * 기준 9-2 — 데이터셋 D 는 허용 목록 필수가 아닌 등급(민감)이고 역할 R 항목이 있다. 변경자 M 은 R 의 구성원이라 이미 D 를 볼 수 있어
   * changeLevel 이 M 을 시드하지 않는다. changeLevel(D → 기밀, tx1)이 D 행을 UPDATE 한 채 커밋 전에 멈춘 사이 R 삭제(tx2)가
   * 시작되면, 영향 집합 잠금이 등급과 무관하게 D 를 잠가야 tx2 가 대기하고 커밋 뒤 새 등급(기밀)으로 판정해 거부된다. 허용 목록 필수 등급만 잠그면 D 가 잠기지
   * 않아 둘 다 성공하고 D 는 아무도 못 보는 고아가 된다.
   */
  @Test
  void concurrentLevelRaiseAndRoleDelete_keepsAViewer() throws Exception {
    long r = newRole("기밀");
    long m = memberOf(r);
    long ds = newDataset("민감");
    fx.grantRole(ds, r);
    Clearance changer = clearanceResolver.resolve(m);
    long toLevel = fx.levelId("기밀");

    var out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                datasetSecurityService.changeLevel(
                    ds, new ChangeDatasetLevelRequest(toLevel, null), changer),
            () -> {
              roleService.deleteRole(r, adminUser);
              return null;
            });

    assertThat(out.secondBlocked()).as("역할 삭제는 등급 올림 커밋 전까지 D 행 잠금에서 대기해야 한다").isTrue();
    assertThat(out.secondError()).isInstanceOf(CodedApiException.class);
    assertThat(codeOf(out.secondError())).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY");
    assertThat(roleExists(r)).isTrue();
    assertThat(datasetLevelOf(ds)).isEqualTo(toLevel);
    assertThat(viewerService.hasViewer(ds, ViewerAssumption.none())).isTrue();
  }
}
