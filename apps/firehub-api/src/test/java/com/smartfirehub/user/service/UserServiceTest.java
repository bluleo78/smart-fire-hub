package com.smartfirehub.user.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.role.exception.RoleReferenceGoneException;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.user.dto.UserDetailResponse;
import com.smartfirehub.user.dto.UserListResponse;
import com.smartfirehub.user.exception.SameAsCurrentPasswordException;
import com.smartfirehub.user.exception.UserNotFoundException;
import com.smartfirehub.user.exception.WrongCurrentPasswordException;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class UserServiceTest extends IntegrationTestBase {

  @Autowired private UserService userService;

  @Autowired private PasswordEncoder passwordEncoder;

  @Autowired private DSLContext dsl;

  @Autowired private MembershipRepository membershipRepository;

  private Long testUserId;

  /** 감사 로그 행위자 — audit_log.user_id 는 "user"(id) FK 라 실제 사용자여야 한다(WD-2). */
  private Long callerId;

  @BeforeEach
  void setUp() {
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "testuser@example.com")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "Test User")
            .set(USER.EMAIL, "test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    joinDefaultTenant(testUserId);
    callerId =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                passwordEncoder,
                "caller@example.com",
                "caller@example.com",
                "Password123",
                "Caller",
                DEFAULT_TEST_TENANT_ID)
            .id();
  }

  @AfterEach
  void tearDownCaller() {
    // 클래스가 @Transactional 이라 testUser 는 롤백되지만 callerId 는 별도 커밋 트랜잭션으로 만들었다.
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, callerId, DEFAULT_TEST_TENANT_ID);
  }

  /**
   * 픽스처 사용자를 기본 테넌트의 ACTIVE 멤버로 만든다.
   *
   * <p>사용자 관리 경로(목록·상세·역할부여·활성화)는 {@code "user"} 가 전역 테이블이라 RLS 로 덮을 수 없어 {@code membership} 조인으로
   * 테넌트를 좁힌다. 멤버십이 없으면 이 테스트의 픽스처는 관리 경로에서 "없는 사용자"(404)로 보인다 — 운영에서도 회원가입이 곧바로 기본 테넌트에 가입시키므로
   * (SignupTransaction) 멤버십이 있는 상태가 정상이다.
   */
  private void joinDefaultTenant(Long userId) {
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, DEFAULT_TEST_TENANT_ID);
  }

  @Test
  void getUsers_returnsPaginatedResults() {
    PageResponse<UserListResponse> result = userService.getUsers("testuser@example.com", 0, 20);

    assertThat(result.content()).hasSizeGreaterThanOrEqualTo(1);
    assertThat(result.content().stream().anyMatch(u -> u.username().equals("testuser@example.com")))
        .isTrue();
    assertThat(result.page()).isEqualTo(0);
    assertThat(result.size()).isEqualTo(20);
  }

  /** WD-124: 붙여 넣은 검색어의 앞뒤 공백 때문에 있는 사용자가 0건으로 나오지 않는다 — 목록과 전체 건수 모두. */
  @Test
  void getUsers_searchWithSurroundingWhitespace_findsSameAsTrimmed() {
    PageResponse<UserListResponse> trimmed = userService.getUsers("testuser@example.com", 0, 20);
    PageResponse<UserListResponse> padded =
        userService.getUsers("  testuser@example.com \t", 0, 20);

    assertThat(padded.content())
        .extracting(UserListResponse::username)
        .contains("testuser@example.com");
    assertThat(padded.content())
        .extracting(UserListResponse::username)
        .containsExactlyElementsOf(
            trimmed.content().stream().map(UserListResponse::username).toList());
    assertThat(padded.totalElements()).isEqualTo(trimmed.totalElements());
  }

  /**
   * 목록 조회도 상세 조회처럼 역할을 함께 반환해야 한다(#586) — admin-manager subagent가 list_users() 한 번의 호출만으로 "역할" 컬럼을
   * 채울 수 있어야 하므로, 목록 응답에 역할이 실려 있는지 회귀 테스트로 고정한다.
   */
  @Test
  void getUsers_includesRolesPerUser() {
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);
    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    PageResponse<UserListResponse> result = userService.getUsers("testuser@example.com", 0, 20);

    UserListResponse target =
        result.content().stream()
            .filter(u -> u.username().equals("testuser@example.com"))
            .findFirst()
            .orElseThrow();
    assertThat(target.roles()).extracting("name").containsExactly("ADMIN");
  }

  @Test
  void getUserById_returnsUserWithRoles() {
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    UserDetailResponse result = userService.getUserById(testUserId, null);

    assertThat(result.id()).isEqualTo(testUserId);
    assertThat(result.username()).isEqualTo("testuser@example.com");
    assertThat(result.roles()).hasSize(1);
    assertThat(result.roles().get(0).name()).isEqualTo("ADMIN");
  }

  @Test
  void getUserById_notFound_throwsException() {
    assertThatThrownBy(() -> userService.getUserById(999L, null))
        .isInstanceOf(UserNotFoundException.class);
  }

  @Test
  void updateProfile_success() {
    userService.updateProfile(testUserId, "New Name", "new@example.com");

    UserDetailResponse updated = userService.getUserById(testUserId, null);
    assertThat(updated.name()).isEqualTo("New Name");
    assertThat(updated.email()).isEqualTo("new@example.com");
  }

  /**
   * 프로필 이메일은 연락처일 뿐 아이디가 아니므로 다른 계정과 같아도 저장된다 (WD-271). 유일성을 걸면 아무 멤버나 남의 주소를 먼저 저장해 그 주소 주인의 계정
   * 생성을 막을 수 있었다.
   */
  @Test
  void updateProfile_emailUsedByAnotherAccount_isSaved() {
    dsl.insertInto(USER)
        .set(USER.USERNAME, "otheruser@example.com")
        .set(USER.PASSWORD, "password")
        .set(USER.NAME, "Other User")
        .set(USER.EMAIL, "taken@example.com")
        .execute();

    userService.updateProfile(testUserId, "New Name", "taken@example.com");

    assertThat(userService.getUserById(testUserId, null).email()).isEqualTo("taken@example.com");
  }

  /** 가장 최근 「프로필 수정」 감사 설명 — 없으면 null (WD-1665). */
  private String latestProfileAuditDescription() {
    return dsl.fetchOptional(
            "SELECT description FROM audit_log WHERE user_id = ? AND description LIKE '프로필 수정%'"
                + " ORDER BY id DESC LIMIT 1",
            testUserId)
        .map(r -> r.get(0, String.class))
        .orElse(null);
  }

  private int profileAuditCount() {
    return dsl.fetchOne(
            "SELECT count(*) FROM audit_log WHERE user_id = ? AND description LIKE '프로필 수정%'",
            testUserId)
        .get(0, Integer.class);
  }

  /** email 을 생략(null)하면 저장된 이메일을 유지하고 감사에는 이름만 싣는다 (WD-1665). */
  @Test
  void updateProfile_emailOmitted_keepsStoredEmail() {
    userService.updateProfile(testUserId, "Name", "keep@example.com");

    userService.updateProfile(testUserId, "New Name", null);

    UserDetailResponse updated = userService.getUserById(testUserId, null);
    assertThat(updated.email()).isEqualTo("keep@example.com");
    assertThat(updated.name()).isEqualTo("New Name");
    assertThat(latestProfileAuditDescription()).endsWith("(바뀐 항목: 이름)");
  }

  /** email 생략 + 이름도 그대로면 변경이 없으므로 감사를 남기지 않는다 (WD-1665). */
  @Test
  void updateProfile_emailOmittedAndNameSame_writesNoAudit() {
    userService.updateProfile(testUserId, "Name", "keep@example.com");
    int before = profileAuditCount();

    userService.updateProfile(testUserId, "Name", null);

    assertThat(profileAuditCount()).isEqualTo(before);
    assertThat(userService.getUserById(testUserId, null).email()).isEqualTo("keep@example.com");
  }

  /** 빈 문자열은 이메일 삭제(null 저장)다 (WD-1665). */
  @Test
  void updateProfile_emptyEmail_clearsEmail() {
    userService.updateProfile(testUserId, "Name", "keep@example.com");

    userService.updateProfile(testUserId, "Name", "");

    assertThat(userService.getUserById(testUserId, null).email()).isNull();
    assertThat(latestProfileAuditDescription()).endsWith("(바뀐 항목: 이메일)");
  }

  @Test
  void changePassword_success() {
    userService.changePassword(testUserId, "Password123", "newpassword");

    String storedPassword =
        dsl.select(USER.PASSWORD).from(USER).where(USER.ID.eq(testUserId)).fetchOne(USER.PASSWORD);
    assertThat(passwordEncoder.matches("newpassword", storedPassword)).isTrue();
  }

  @Test
  void changePassword_wrongCurrentPassword_throwsException() {
    // 현재 비밀번호 불일치 → 400 + 코드 WRONG_CURRENT_PASSWORD (#27, WD-572 — 웹이 코드로 포커스 대상을 고른다)
    assertThatThrownBy(() -> userService.changePassword(testUserId, "wrongpass", "newpass"))
        .isInstanceOfSatisfying(
            WrongCurrentPasswordException.class,
            ex -> {
              assertThat(ex.status()).isEqualTo(HttpStatus.BAD_REQUEST);
              assertThat(ex.code()).isEqualTo("WRONG_CURRENT_PASSWORD");
            })
        .hasMessage("현재 비밀번호가 올바르지 않습니다");
  }

  @Test
  void changePassword_sameAsCurrent_throwsCodedException() {
    // 새 비밀번호가 현재와 같음 → 400 + 코드 SAME_AS_CURRENT_PASSWORD (WD-572 — 현재 비밀번호 불일치와 코드로 구분)
    assertThatThrownBy(() -> userService.changePassword(testUserId, "Password123", "Password123"))
        .isInstanceOfSatisfying(
            SameAsCurrentPasswordException.class,
            ex -> {
              assertThat(ex.status()).isEqualTo(HttpStatus.BAD_REQUEST);
              assertThat(ex.code()).isEqualTo("SAME_AS_CURRENT_PASSWORD");
            })
        .hasMessage("새 비밀번호는 현재 비밀번호와 달라야 합니다");
  }

  @Test
  void setUserRoles_success() {
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    Long userRoleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);

    // ADMIN 부여는 ADMIN 만 할 수 있다(WD-116) — 행위자를 이 테넌트 ADMIN 으로 만든다.
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, callerId, DEFAULT_TEST_TENANT_ID, "ADMIN");
    // callerId를 testUserId와 다르게 설정하여 자기 자신 역할 제거 보호 로직 비활성화
    userService.setUserRoles(testUserId, List.of(adminRoleId, userRoleId), callerId);

    UserDetailResponse detail = userService.getUserById(testUserId, null);
    assertThat(detail.roles()).hasSize(2);
  }

  /** 테스트 전용 사용자 정의 역할(시스템 아님)을 만들어 id 를 돌려준다. 클래스가 @Transactional 이라 롤백된다. */
  private Long createCustomRole(String name) {
    return dsl.insertInto(ROLE)
        .set(ROLE.NAME, name)
        .set(ROLE.IS_SYSTEM, false)
        .returning(ROLE.ID)
        .fetchOne()
        .getId();
  }

  private Long roleId(String name) {
    return dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq(name)).fetchOne(ROLE.ID);
  }

  private void giveRoles(Long userId, Long... roleIds) {
    for (Long id : roleIds) {
      dsl.insertInto(USER_ROLE).set(USER_ROLE.USER_ID, userId).set(USER_ROLE.ROLE_ID, id).execute();
    }
  }

  private List<Long> savedRoleIds(Long userId) {
    return dsl.select(USER_ROLE.ROLE_ID)
        .from(USER_ROLE)
        .where(USER_ROLE.USER_ID.eq(userId))
        .fetch(USER_ROLE.ROLE_ID);
  }

  /** WD-1197: 빈 목록은 "전체 제거" 가 아니라 USER 만 남긴다. */
  @Test
  void setUserRoles_emptyList_keepsOnlyUser() {
    Long userRoleId = roleId("USER");
    Long custom = createCustomRole("WD1197_EMPTY");
    giveRoles(testUserId, userRoleId, custom);

    userService.setUserRoles(testUserId, List.of(), callerId);

    assertThat(savedRoleIds(testUserId)).containsExactly(userRoleId);
  }

  @Test
  void setUserRoles_null_keepsOnlyUser() {
    Long userRoleId = roleId("USER");
    Long custom = createCustomRole("WD1197_NULL");
    giveRoles(testUserId, userRoleId, custom);

    userService.setUserRoles(testUserId, null, callerId);

    assertThat(savedRoleIds(testUserId)).containsExactly(userRoleId);
  }

  /** USER 가 빠진 요청은 USER 가 더해지고, 이미 있으면 중복 저장되지 않는다. */
  @Test
  void setUserRoles_withoutUser_addsUser() {
    Long userRoleId = roleId("USER");
    Long custom = createCustomRole("WD1197_ADD");

    userService.setUserRoles(testUserId, List.of(custom), callerId);
    assertThat(savedRoleIds(testUserId)).containsExactlyInAnyOrder(userRoleId, custom);

    // USER 를 이미 포함한 요청(중복 id 포함)도 USER 는 한 번만 저장된다.
    userService.setUserRoles(testUserId, List.of(userRoleId, custom, userRoleId), callerId);
    assertThat(savedRoleIds(testUserId)).containsExactlyInAnyOrder(userRoleId, custom);
  }

  /** 이미 USER 가 빠진 회원: expectedRoleIds 는 저장된 실제 상태 기준이라 409 없이 USER 가 추가되고 감사에 남는다. */
  @Test
  void setUserRoles_memberMissingUser_addsUserAndAudits() {
    Long userRoleId = roleId("USER");
    Long custom = createCustomRole("WD1197_MISSING");
    giveRoles(testUserId, custom); // USER 없음

    userService.setUserRoles(testUserId, List.of(custom), List.of(custom), callerId);

    assertThat(savedRoleIds(testUserId)).containsExactlyInAnyOrder(userRoleId, custom);
    String metadata =
        dsl.fetchValue(
                "select metadata::text from audit_log where action_type = 'ROLE_ASSIGN'"
                    + " and resource = 'user' and resource_id = ?",
                String.valueOf(testUserId))
            .toString();
    assertThat(metadata).contains("\"USER\"");
  }

  @Test
  void setUserRoles_staleExpected_isRejectedAndRevokedAdminStaysRevoked() {
    // WD-440: 화면을 연 뒤 다른 관리자가 ADMIN 을 회수했다 — 옛 화면이 본 목록(ADMIN 포함)을 기준으로 저장하면 409, ADMIN 은 되살아나지
    // 않는다.
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);
    Long userRoleId = dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("USER")).fetchOne(ROLE.ID);
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, callerId, DEFAULT_TEST_TENANT_ID, "ADMIN");
    userService.setUserRoles(testUserId, List.of(adminRoleId, userRoleId), callerId);
    List<Long> screenSaw = List.of(adminRoleId, userRoleId);

    // 다른 관리자의 ADMIN 회수(그 화면은 최신 목록을 기준으로 보낸다)
    userService.setUserRoles(testUserId, List.of(userRoleId), screenSaw, callerId);

    // 옛 화면: ADMIN 이 체크된 채 저장 → 거부
    assertThatThrownBy(() -> userService.setUserRoles(testUserId, screenSaw, screenSaw, callerId))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(UserService.ROLES_EDIT_CONFLICT_MESSAGE);
    assertThat(userService.getUserById(testUserId, null).roles())
        .extracting(r -> r.name())
        .containsExactly("USER");

    // 최신 목록을 기준으로 보내면 저장된다(순서 무관)
    userService.setUserRoles(testUserId, List.of(userRoleId), List.of(userRoleId), callerId);
  }

  /**
   * WD-1322: 화면을 연 뒤 삭제된 역할 id 를 저장하면 코드 없는 FK 409 이 아니라 ROLE_REFERENCE_GONE 409 로 거부되고 아무것도 바뀌지
   * 않는다.
   */
  @Test
  void setUserRoles_withDeletedRoleId_throwsRoleReferenceGone() {
    Long userRoleId = roleId("USER");
    Long deleted = createCustomRole("WD1322_DELETED");
    giveRoles(testUserId, userRoleId);
    // 호출자는 ADMIN 이 아니다(role:assign 위임자) — 보이지 않는 id 는 역할 범위 403 이 아니라 같은 409 를 받는다(WD-1322 리뷰 후속).
    dsl.deleteFrom(ROLE).where(ROLE.ID.eq(deleted)).execute();

    assertThatThrownBy(
            () ->
                userService.setUserRoles(
                    testUserId, List.of(userRoleId, deleted), List.of(userRoleId), callerId))
        .isInstanceOfSatisfying(
            RoleReferenceGoneException.class,
            ex -> {
              assertThat(ex.status()).isEqualTo(HttpStatus.CONFLICT);
              assertThat(ex.code()).isEqualTo("ROLE_REFERENCE_GONE");
            })
        .hasMessage(RoleReferenceGoneException.MESSAGE);

    assertThat(savedRoleIds(testUserId)).containsExactly(userRoleId);
    Object audits =
        dsl.fetchValue(
            "select count(*) from audit_log where action_type = 'ROLE_ASSIGN'"
                + " and resource = 'user' and resource_id = ?",
            String.valueOf(testUserId));
    assertThat(((Number) audits).longValue()).isZero();
  }

  /** WD-1322: 기대 역할이 지금과 다르면(동시 편집) 삭제된 역할이 섞여 있어도 EDIT_CONFLICT 판정이 먼저다. */
  @Test
  void setUserRoles_expectedMismatchAndDeletedRole_editConflictFirst() {
    Long userRoleId = roleId("USER");
    Long deleted = createCustomRole("WD1322_FIRST");
    giveRoles(testUserId, userRoleId);
    dsl.deleteFrom(ROLE).where(ROLE.ID.eq(deleted)).execute();

    // 화면이 본 목록(USER + 삭제된 역할)이 지금(USER 만)과 다르다.
    assertThatThrownBy(
            () ->
                userService.setUserRoles(
                    testUserId,
                    List.of(userRoleId, deleted),
                    List.of(userRoleId, deleted),
                    callerId))
        .isInstanceOf(EditConflictException.class);
  }

  @Test
  void setUserActive_success() {
    // 일반 유저(ADMIN 아님) 비활성화는 정상 동작 — callerId를 대상과 다르게 설정
    userService.setUserActive(testUserId, false, callerId);

    // 멤버십만 정지되고 전역 계정 활성은 그대로다(WD-2).
    assertThat(
            membershipRepository
                .findInTenant(testUserId, DEFAULT_TEST_TENANT_ID)
                .orElseThrow()
                .status())
        .isEqualTo("SUSPENDED");
    assertThat(
            dsl.select(USER.IS_ACTIVE)
                .from(USER)
                .where(USER.ID.eq(testUserId))
                .fetchOne(USER.IS_ACTIVE))
        .isTrue();
  }

  @Test
  void setUserActive_self_throwsException() {
    // 자기 자신 비활성화 차단 — 사용자가 1인칭으로 자기 계정을 지칭해도 AI 에이전트가
    // 이를 실행해버린 사고(#585)에 대한 서버측 방어선. callerId == 대상 userId 면 거부.
    assertThatThrownBy(() -> userService.setUserActive(testUserId, false, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("자기 자신은 정지하거나 제거할 수 없습니다");

    UserDetailResponse detail = userService.getUserById(testUserId, null);
    assertThat(detail.isActive()).isTrue();
  }

  @Test
  void setUserActive_selfActivation_allowed() {
    // 자기 자신을 "활성화"하는 것은 위험하지 않으므로 차단 대상이 아니다 (active=true 는 통과).
    userService.setUserActive(testUserId, true, testUserId);

    UserDetailResponse detail = userService.getUserById(testUserId, null);
    assertThat(detail.isActive()).isTrue();
  }

  // setUserActive_lastAdmin_throwsException 삭제: 공유 기본 테넌트에는 다른 테스트의 ADMIN 이 섞여 판정이
  // 오염된다.
  // MembershipLifecycleServiceTest.lastActiveAdmin_rejected_whenOtherAdminSuspendedInThisTenant
  // (전용 테넌트)로 대체했다.

  @Test
  void setUserActive_lastAdmin_allowActivation() {
    // 비활성 ADMIN을 다시 활성화하는 것은 항상 허용
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 먼저 다른 ADMIN을 하나 더 만들어 비활성화 가능 상태로
    Long adminUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "admin2@example.com")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "Admin 2")
            .set(USER.EMAIL, "admin2@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    joinDefaultTenant(adminUserId);
    membershipRepository.updateStatus(adminUserId, DEFAULT_TEST_TENANT_ID, "SUSPENDED");

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, adminUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 비활성 ADMIN 계정 활성화 — 잠금 규칙에 걸리지 않고 성공해야 함. ADMIN 멤버 재활성은 ADMIN 만 할 수 있으므로(WD-277) 호출자도 ADMIN 으로
    // 둔다.
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, callerId, DEFAULT_TEST_TENANT_ID, "ADMIN");
    userService.setUserActive(adminUserId, true, callerId);

    assertThat(
            membershipRepository
                .findInTenant(adminUserId, DEFAULT_TEST_TENANT_ID)
                .orElseThrow()
                .isActive())
        .isTrue();
  }

  @Test
  void setUserActive_multipleAdmins_allowDeactivation() {
    // 활성 ADMIN이 2명 이상이면 한 명 비활성화 허용 (#146)
    Long adminRoleId =
        dsl.select(ROLE.ID).from(ROLE).where(ROLE.NAME.eq("ADMIN")).fetchOne(ROLE.ID);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, testUserId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    Long secondAdminId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "admin3@example.com")
            .set(USER.PASSWORD, passwordEncoder.encode("Password123"))
            .set(USER.NAME, "Admin 3")
            .set(USER.EMAIL, "admin3@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    joinDefaultTenant(secondAdminId);

    dsl.insertInto(USER_ROLE)
        .set(USER_ROLE.USER_ID, secondAdminId)
        .set(USER_ROLE.ROLE_ID, adminRoleId)
        .execute();

    // 2명의 활성 ADMIN 중 한 명 비활성화 — 예외 없이 성공해야 함. ADMIN 멤버 정지는 ADMIN 만 할 수 있으므로(WD-277) 호출자도 ADMIN 으로
    // 둔다.
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, callerId, DEFAULT_TEST_TENANT_ID, "ADMIN");
    userService.setUserActive(testUserId, false, callerId);

    assertThat(
            membershipRepository
                .findInTenant(testUserId, DEFAULT_TEST_TENANT_ID)
                .orElseThrow()
                .status())
        .isEqualTo("SUSPENDED");
  }
}
