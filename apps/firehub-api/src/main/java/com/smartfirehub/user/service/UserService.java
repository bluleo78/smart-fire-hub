package com.smartfirehub.user.service;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.auth.repository.RefreshTokenRepository;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.role.dto.RoleResponse;
import com.smartfirehub.role.exception.RoleNotFoundException;
import com.smartfirehub.role.exception.RoleReferenceGoneException;
import com.smartfirehub.role.repository.RoleRepository;
import com.smartfirehub.role.service.RoleGrantGuard;
import com.smartfirehub.tenant.dto.TenantMembership;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.tenant.repository.TenantRepository;
import com.smartfirehub.user.dto.AddMemberRequest;
import com.smartfirehub.user.dto.AddMemberResponse;
import com.smartfirehub.user.dto.MemberLookupResponse;
import com.smartfirehub.user.dto.OwnershipTransferResult;
import com.smartfirehub.user.dto.UserDetailResponse;
import com.smartfirehub.user.dto.UserListResponse;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.exception.SameAsCurrentPasswordException;
import com.smartfirehub.user.exception.TenantSuspendedForWebMemberAddException;
import com.smartfirehub.user.exception.UserNotFoundException;
import com.smartfirehub.user.exception.WrongCurrentPasswordException;
import com.smartfirehub.user.repository.UserRepository;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 사용자 관리 서비스.
 *
 * <p><b>테넌트 경계에 대하여.</b> {@code "user"} 는 전역 테이블(tenant_id 없음, RLS 없음)이라 다른 도메인처럼 RLS 가 알아서 격리해 주지
 * 않는다. 그래서 <b>관리 경로</b>(목록·상세·역할부여·활성화)는 여기서 명시적으로 "현재 테넌트의 멤버(ACTIVE·SUSPENDED 모두)" 로 좁힌다 — 정지 멤버를
 * 제외하면 재활성·제거 수단이 사라지기 때문이다. 반면 <b>자기 자신 경로</b> ({@code getMyProfile}, {@code updateProfile},
 * {@code changePassword})는 전역 정체성이므로 좁히지 않는다 — 사용자는 여러 테넌트에 속할 수 있고, 자기 이름·비밀번호는 테넌트에 딸린 속성이 아니다.
 */
@Service
@RequiredArgsConstructor
public class UserService {

  private final UserRepository userRepository;
  private final OwnershipTransferAuditor ownershipTransferAuditor;
  private final RoleRepository roleRepository;
  private final PasswordEncoder passwordEncoder;
  private final MembershipRepository membershipRepository;
  private final AuditLogService auditLogService;
  private final RefreshTokenRepository refreshTokenRepository;
  private final TenantMemberAdder tenantMemberAdder;
  private final OwnershipTransferService ownershipTransferService;
  private final TenantRepository tenantRepository;
  private final RoleGrantGuard roleGrantGuard;
  // 정지·제거된 멤버의 그 워크스페이스 알림 스트림을 닫는다(WD-187)
  private final SseEmitterRegistry sseEmitterRegistry;

  /**
   * 사용자 목록 조회. 각 사용자의 역할도 함께 내려준다(#586).
   *
   * <p>역할은 페이지에 담긴 사용자 ID들을 모아 {@link RoleRepository#findByUserIds} 로 <b>한 번에</b> 배치 조회한다 — 사용자마다
   * {@code findByUserId}를 호출하면 페이지 크기만큼 N+1 쿼리가 발생하기 때문이다(AI 에이전트의 admin-manager subagent가 목록 표시에
   * 역할 컬럼을 요구하는데, 기존에는 목록 조회 한 번으로는 역할을 채울 방법이 없어 항상 빈 컬럼으로 응답했다).
   */
  @Transactional(readOnly = true)
  public PageResponse<UserListResponse> getUsers(String search, int page, int size) {
    long tenantId = TenantContext.require("사용자 목록 조회");
    List<UserResponse> content = userRepository.findAllPaginated(tenantId, search, page, size);
    List<Long> userIds = content.stream().map(UserResponse::id).toList();
    Map<Long, List<RoleResponse>> rolesByUserId = roleRepository.findByUserIds(userIds);
    // 활성 열 = 이 워크스페이스 멤버십 상태(전역 계정 활성 아님, WD-2).
    Map<Long, TenantMembership> memberships = membershipRepository.findInTenant(tenantId, userIds);
    List<UserListResponse> withRoles =
        content.stream()
            .map(
                user -> {
                  TenantMembership m = memberships.get(user.id());
                  UserResponse shown = user.withActive(m != null && m.isActive());
                  // accountActive 는 덮어쓰기 전 전역 값(WD-3) — 운영자 비활성화를 목록에서 가리지 않는다.
                  return UserListResponse.of(
                      shown,
                      rolesByUserId.getOrDefault(user.id(), List.of()),
                      m == null ? null : m.role(),
                      user.isActive());
                })
            .toList();
    long totalElements = userRepository.countAll(tenantId, search);
    int totalPages = (int) Math.ceil((double) totalElements / size);
    return new PageResponse<>(withRoles, page, size, totalElements, totalPages);
  }

  /**
   * 관리 경로의 사용자 상세. 현재 테넌트의 멤버가 아니면 404. 호출자 기준 필드(소유권 이전 카드용, WD-1132)를 함께 채운다 — {@code viewerId} 가
   * null 이면 {@code viewerIsOwner} 는 false.
   *
   * <p><b>왜 403 이 아니라 404 인가:</b> 403 은 "그 id 의 사용자는 존재하지만 너는 볼 수 없다" 를 알려 준다. 그러면 다른 테넌트의 사용자 id 를
   * 훑어 존재 여부를 열거할 수 있다(계정 열거). 남의 테넌트 사용자는 이 테넌트 입장에서 <b>없는 것</b>으로 보이는 것이 옳다.
   */
  @Transactional(readOnly = true)
  public UserDetailResponse getUserById(Long id, Long viewerId) {
    long tenantId = TenantContext.require("사용자 상세");
    TenantMembership membership = requireTenantMember(id);
    UserDetailResponse base = loadDetail(id);
    // base 는 loadDetail(전역 user 행) 결과라 base.isActive() 가 전역 계정 활성이다(WD-3).
    return new UserDetailResponse(
        base.id(),
        base.username(),
        base.email(),
        base.name(),
        membership.isActive(),
        base.createdAt(),
        base.roles(),
        membership.role(),
        isLastActiveAdmin(id, membership, tenantId),
        base.isActive(),
        tenantRepository.findName(tenantId).orElse(null),
        firstOwnerName(tenantId),
        viewerId != null && isOwner(viewerId, tenantId));
  }

  /** 사용자가 이 테넌트의 OWNER 멤버십을 가졌는가(멤버가 아니면 false). */
  private boolean isOwner(Long userId, long tenantId) {
    return membershipRepository
        .findInTenant(userId, tenantId)
        .map(TenantMembership::isOwner)
        .orElse(false);
  }

  /**
   * 이 테넌트의 「지금 소유자」 이름 — OWNER 중 멤버십이 ACTIVE 이고 계정도 활성인 첫 사람(user_id 오름차순). 소유권 이전 카드가 보인다. 정지·비활성
   * 소유자를 지금 소유자로 보이면 실제로 일할 수 있는 소유자가 있는 것처럼 오해하므로 건너뛰고, 해당자가 없으면 null 이다(카드는 「지정된 소유자가 없습니다」).
   */
  private String firstOwnerName(long tenantId) {
    // WD-1158: 소유자마다 멤버십·계정을 따로 조회하던 N+1 을 없앤다 — 활성 거름 한 번 + 사용자 일괄 조회 한 번. 순서는 소유자 id 오름차순
    // 그대로 유지한다(일괄 조회 결과의 순서는 보장되지 않으므로 id 로 찾는다).
    List<Long> ownerIds = membershipRepository.findOwnerUserIds(tenantId);
    if (ownerIds.isEmpty()) {
      return null;
    }
    // 활성 판정은 이전 isActiveOwner 와 같다 — 멤버십 ACTIVE(findByIds 가 거름) + 계정 활성. 테넌트 상태는 보지 않는다(정지 테넌트에서도
    // 이름이 보여야 한다).
    Map<Long, UserResponse> byId =
        userRepository.findByIds(tenantId, ownerIds).stream()
            .filter(UserResponse::isActive)
            .collect(Collectors.toMap(UserResponse::id, u -> u, (a, b) -> a));
    return ownerIds.stream()
        .map(byId::get)
        .filter(Objects::nonNull)
        .findFirst()
        .map(UserResponse::name)
        .orElse(null);
  }

  /**
   * 워크스페이스 소유자 본인이 다른 활성 멤버에게 소유권을 넘긴다(WD-1132). 호출자가 소유자가 아니면 403, 자기 자신이면 400.
   *
   * <p>자기 자신 400 을 소유자 403 보다 뒤, 서비스 판정(이미 유일 소유자 409)보다 앞에 둔다 — 소유자가 자기에게 넘기려는 경우 "이미 소유자" 409 가
   * 아니라 입력 오류 400 으로 보이게 한다. 소유자 판정은 테넌트 잠금을 잡은 뒤 읽어, 동시에 두 번 넘기는 요청이 낡은 소유자 상태로 통과하지 못하게 한다. 이전과
   * 감사는 한 트랜잭션이다.
   */
  @Transactional
  public void transferOwnership(Long callerId, Long targetUserId, String confirmName) {
    long tenantId = TenantContext.require("소유권 이전");
    userRepository.acquireMemberAdminGuardLock(tenantId);
    if (!isOwner(callerId, tenantId)) {
      throw new CodedApiException(
          HttpStatus.FORBIDDEN, "NOT_WORKSPACE_OWNER", "워크스페이스 소유자만 소유권을 넘길 수 있습니다");
    }
    if (callerId.equals(targetUserId)) {
      throw new IllegalArgumentException("자기 자신에게는 소유권을 넘길 수 없습니다");
    }
    // ADMIN 부여에 roleGrantGuard 를 따로 걸지 않는다 — 소유권 이전은 소유자만 할 수 있는 최상위 권한이고, 대상은 ADMIN 의 상위인 OWNER 가
    // 된다.
    // 역할 가드는 role:assign 위임자가 자기 범위 밖 역할로 올라서는 것을 막는 장치인데, 소유자에게는 올라설 위가 없다.
    OwnershipTransferResult result =
        ownershipTransferService.transfer(tenantId, targetUserId, confirmName);
    // 워크스페이스 감사(OWNER_TRANSFER + 새 ADMIN 사용자별 ROLE_ASSIGN)는 콘솔 경로와 공용 도우미가 쓴다.
    ownershipTransferAuditor.logTransfer(callerId, actorName(callerId), result, null);
  }

  /**
   * 대상이 지금 이 테넌트의 마지막 활성 ADMIN 인가(정지·제거하면 활성 ADMIN 이 0 이 되는가).
   *
   * <p>대상이 "활성 ADMIN 집합" 에 들어 있는지를 {@code countActiveAdmins} 와 같은 조건(멤버십 ACTIVE + 전역 계정 활성 + 이 테넌트
   * ADMIN)으로 판정한다. 전역 비활성(#784 운영자 비활성화) 대상은 이미 집합 밖이라 빼도 활성 ADMIN 수가 변하지 않으므로, 이를 건너뛰지 않으면 남은
   * ADMIN 이 거짓 409 로 막힌다.
   */
  private boolean isLastActiveAdmin(Long userId, TenantMembership membership, long tenantId) {
    return membership.isActive()
        && userRepository.findById(userId).map(u -> u.isActive()).orElse(false)
        && userRepository.hasAdminRole(userId)
        && userRepository.countActiveAdmins(tenantId) <= 1;
  }

  /**
   * 정지·제거 공통 잠금 방지 규칙. 서버가 최종 판정한다(웹의 비활성 버튼은 안내일 뿐). 순서: 자기 자신(400) → OWNER(409) → 마지막 활성
   * ADMIN(409) → 호출자 범위(403, WD-277 — {@link #assertMemberWithinCallerScope}). 서버 가드인 이유: AI 에이전트가
   * 자기 계정을 비활성화한 사고(#585)와 마지막 관리자 잠금(#146) 재발 방지.
   */
  private void assertRemovable(
      Long userId, Long callerId, TenantMembership membership, long tenantId) {
    if (userId.equals(callerId)) {
      throw new IllegalArgumentException("자기 자신은 정지하거나 제거할 수 없습니다");
    }
    if (membership.isOwner()) {
      throw new IllegalStateException("워크스페이스 소유자는 정지하거나 제거할 수 없습니다");
    }
    if (isLastActiveAdmin(userId, membership, tenantId)) {
      throw new IllegalStateException("이 워크스페이스의 마지막 활성 ADMIN 은 정지하거나 제거할 수 없습니다");
    }
    assertMemberWithinCallerScope(userId, callerId);
  }

  /**
   * 정지·재활성·제거 대상의 역할이 호출자 범위 안인지(WD-277). 정지·제거는 대상 역할 전부의 회수, 재활성은 그 역할들을 되살리는 것과 같아 역할 변경과 같은 범위를
   * 받는다 — {@code user:write} 위임자가 역할 변경으로는 막힌 ADMIN 무력화를 정지·제거로 우회했다. 기본 USER 역할은 빼는데, 멤버 추가와 같은
   * 이유다: 모든 멤버의 기본값이라 검사하면 USER 권한을 일부 갖지 않은 위임자는 평범한 멤버도 정지·제거할 수 없다.
   */
  private void assertMemberWithinCallerScope(Long userId, Long callerId) {
    Long userRoleId = userRoleId();
    // role/user_role 은 RLS 대상이라 현재 테넌트(= 대상 워크스페이스)의 역할만 나온다.
    List<Long> roleIds =
        roleRepository.findByUserId(userId).stream()
            .map(RoleResponse::id)
            .filter(id -> !id.equals(userRoleId))
            .toList();
    roleGrantGuard.assertCanRemoveMember(callerId, roleIds);
  }

  /**
   * 자기 자신의 프로필. <b>테넌트로 좁히지 않는다</b> — 전역 정체성이다.
   *
   * <p>{@code getUserById} 와 별도 메서드인 이유: 하나로 두면 관리 경로에 테넌트 술어를 넣는 순간 {@code /users/me} 까지 막힌다(테넌트
   * 미선택 상태나 멤버십 정리 중인 사용자가 자기 프로필조차 못 본다). 포함되는 역할 목록은 {@code role}/{@code user_role} 이 RLS 대상이므로
   * 자연히 현재 테넌트 것만 나온다.
   */
  @Transactional(readOnly = true)
  public UserDetailResponse getMyProfile(Long userId) {
    return loadDetail(userId);
  }

  private UserDetailResponse loadDetail(Long id) {
    UserResponse user = userRepository.findById(id).orElseThrow(UserNotFoundException::new);
    List<RoleResponse> roles = roleRepository.findByUserId(id);
    return new UserDetailResponse(
        user.id(),
        user.username(),
        user.email(),
        user.name(),
        user.isActive(),
        user.createdAt(),
        roles);
  }

  /**
   * 대상이 현재 테넌트의 멤버(ACTIVE·SUSPENDED)가 아니면 {@link UserNotFoundException}(→ 404).
   *
   * <p>정지 멤버도 통과시키는 이유(WD-2): 정지 멤버를 404 로 만들면 재활성·제거·역할 변경이 불가능하다. 존재하지 않는 사용자와 남의 테넌트 사용자가 같은 404
   * 인 것은 그대로다(계정 열거 방지).
   */
  private TenantMembership requireTenantMember(Long userId) {
    long tenantId = TenantContext.require("사용자 관리 대상 확인");
    return membershipRepository
        .findInTenant(userId, tenantId)
        .orElseThrow(UserNotFoundException::notInWorkspace);
  }

  /**
   * 내 프로필(이름·이메일) 수정. 실제로 바뀐 항목이 있으면 같은 트랜잭션에서 감사 1행(resource=user, UPDATE)을 남긴다(WD-465).
   *
   * <p>감사에는 바뀐 항목의 <b>이름</b>(name·email)만 싣고 새 이름·이메일 값은 싣지 않는다 — 감사 화면은 audit:read 만 있으면 볼 수 있다.
   * 같은 값으로 다시 저장하면 기록하지 않고, 없는 사용자(404)는 쓰기 전에 끊겨 기록이 남지 않는다. 테넌트를 고르지 않은 토큰이면 감사 행의 tenant_id 가 비어
   * 테넌트 감사 화면에는 보이지 않는다(비밀번호 변경 감사와 같다).
   *
   * <p>email 규칙(WD-1665): null(요청에서 생략했거나 JSON null 로 보냄)=저장된 이메일 유지, 빈 문자열=삭제(null 저장), 그 밖=그 값.
   * 생략을 삭제로 읽으면 이름만 보내는 부분 갱신 클라이언트가 이메일을 조용히 지우기 때문이다.
   */
  @Transactional
  public void updateProfile(Long userId, String name, String email) {
    // 사용자 행을 먼저 잠근다 — email 생략 시 앞서 읽은 이메일을 다시 쓰므로, 잠그지 않으면 그 사이 커밋된 다른 저장의 이메일 변경을
    // 옛 값으로 덮어쓸 수 있다. 같은 사용자의 프로필 저장끼리 이 트랜잭션 뒤로 줄 세운다 (WD-1665).
    userRepository.lockActiveFlag(userId).orElseThrow(UserNotFoundException::new);
    UserResponse before = userRepository.findById(userId).orElseThrow(UserNotFoundException::new);
    // 프로필 이메일은 연락처라 다른 계정과 같아도 막지 않는다 — 이유는 TemporaryAccountCreator (WD-271).
    String newEmail;
    if (email == null) {
      newEmail = before.email(); // 생략 — 저장된 값 유지
    } else {
      newEmail = email.isEmpty() ? null : email; // 빈 문자열 — 명시 삭제
    }
    if (!userRepository.update(userId, name, newEmail)) {
      throw new UserNotFoundException();
    }
    List<String> changedFields = new ArrayList<>();
    if (!Objects.equals(before.name(), name)) {
      changedFields.add("name");
    }
    if (!Objects.equals(before.email(), newEmail)) {
      changedFields.add("email");
    }
    if (changedFields.isEmpty()) {
      return; // 실제 변경 없음 — 감사 생략
    }
    String labels =
        String.join("·", changedFields.stream().map(f -> "name".equals(f) ? "이름" : "이메일").toList());
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("name", before.username());
    metadata.put("changedFields", List.copyOf(changedFields));
    audit(
        userId,
        "UPDATE",
        userId,
        "프로필 수정: " + before.username() + " (바뀐 항목: " + labels + ")",
        metadata);
  }

  /**
   * 현재 테넌트에 멤버를 추가한다(WD-2). 단일 트랜잭션.
   *
   * <ul>
   *   <li>계정 없음 → 임시 비밀번호로 계정 생성(변경 강제 표식 on) + 이 테넌트 멤버십 + 역할. 기본 테넌트 자동 소속은 하지 않는다(가입 경로와 다름).
   *   <li>계정 있음 + 비멤버 → 멤버십·역할만. 비밀번호·이름 불변, temporaryPassword 무시.
   *   <li>이미 멤버(ACTIVE/SUSPENDED) → 409. 정지 멤버는 코드로 구분하고 userId 를 실어 상세 링크를 돕는다.
   * </ul>
   *
   * <p>역할 검증을 계정 생성보다 <b>먼저</b> 하는 이유: 잘못된 roleId 로 400 이 나면 트랜잭션이 롤백되긴 하지만, 앞에서 끊으면 불필요한 해시 계산·쓰기
   * 자체가 없다.
   *
   * <p>역할 범위(WD-116): 호출자가 고른 역할은 호출자 범위 안이어야 한다({@link RoleGrantGuard}) — {@code role:assign} 위임자가
   * ADMIN 계정을 만들어 우회하지 못하게. 자동으로 붙는 기본 USER 역할은 검사하지 않는다: 호출자가 고른 것이 아니라 모든 멤버의 기본값이고, 검사하면 USER
   * 권한을 일부 갖지 않은 {@code user:write} 위임자는 역할 없이도 멤버를 추가할 수 없게 된다.
   */
  @Transactional
  public AddMemberResponse addMember(AddMemberRequest request, Long callerId) {
    long tenantId = TenantContext.require("멤버 추가");
    String email = normalizeMemberEmail(request.email());
    Set<Long> chosen = validateRequestedRoles(request.roleIds());
    // USER 를 항상 넣는 이유: USER 는 워크스페이스 기본 역할이다. 초대된 멤버가 권한을 하나도 갖지 않는 상태를 만들지 않는다(사용자 결정, 계획
    // "판단 사항 1"). 선택 역할은 USER 에 추가된다. USER id 는 한 번만 조회해 합치기·범위 검사 제외에 함께 쓴다.
    Long userRoleId = userRoleId();
    Set<Long> roleIds = new LinkedHashSet<>(chosen);
    roleIds.add(userRoleId);
    // 400(없는 역할) 판정 뒤, 계정 생성 전에 범위를 본다 — 거부되면 아무것도 쓰지 않는다. 기본 USER 는 호출자가 고른 것이 아니므로 뺀다.
    chosen.remove(userRoleId);
    roleGrantGuard.assertCanChangeRoles(callerId, chosen);

    // WD-1417: 테넌트 정지와 겹치는 경합을 막으려고 첫 쓰기(계정·멤버십 생성) 전에 테넌트 행을 공유 잠금(FOR SHARE)으로 읽어 재판단한다.
    // 요청 진입 시점의 ACTIVE 판정만으로는 부족하다 — 멤버십 INSERT 의 외래 키 검사는 테넌트 행에 KEY SHARE 만 잡아 status 열을 바꾸는 정지
    // UPDATE 와 충돌하지 않으므로, 정지가 커밋된 뒤에도 멤버가 붙을 수 있었다. FOR SHARE 는 그 UPDATE 와 충돌한다: 정지가 먼저면 여기서
    // 커밋을 기다렸다 SUSPENDED 를 보고 거부되고, 이 요청이 먼저면 정지 UPDATE 가 이 트랜잭션 커밋까지 기다린다. 공유 잠금끼리는 충돌하지 않아
    // 동시 멤버 추가는 서로 막지 않는다(Tibero 는 PlatformSql.lockShare 가 FOR UPDATE 로 대체한다). 거부되면 아직 아무것도 쓰지 않았다.
    String tenantStatus =
        tenantRepository
            .lockStatus(tenantId)
            .orElseThrow(
                () ->
                    new CodedApiException(
                        HttpStatus.NOT_FOUND, "TENANT_NOT_FOUND", "워크스페이스를 찾을 수 없습니다"));
    if (!"ACTIVE".equals(tenantStatus)) {
      throw new TenantSuspendedForWebMemberAddException();
    }

    // 계정 확보·멤버십·역할·중복 409 번역은 운영자 콘솔 경로와 공유하는 TenantMemberAdder 가 맡는다(WD-750). 같은 트랜잭션에 합류한다.
    // 새 계정일 때만 이름·임시 비밀번호가 필요하다(WD-751) — 기존 계정이면 둘 다 쓰지 않으므로 DTO 는 선택값으로 받고, 계정 유무를 먼저
    // 갈라 새 계정 경로에서만 계정을 만들기 전에 막는다. 모든 경로의 판정 순서는 하나다(WD-779): 역할 검증 → 역할 범위 → 테넌트 정지(409, WD-1417)
    // → 이미 멤버(409) →
    // 비활성(409) → 새 계정 필드(400) → 생성. 멤버십 조회는 addExisting 안에서 한 번만 한다(여기서 따로 조회하지 않는다).
    // 비활성 계정은 웹 경로에서도 거부한다(WD-771): 로그인할 수 없는 계정을 붙여도 들어가지 못하고, 워크스페이스 관리자는 플랫폼 계정을 활성화할 수
    // 없어 화면에서 풀 방법이 없다 — 그래서 웹 전용 문구(플랫폼 운영자에게 요청)를 쓴다.
    Optional<UserResponse> account = userRepository.findByUsernameIgnoreCase(email);
    TenantMemberAdder.Result added;
    if (account.isPresent()) {
      added =
          tenantMemberAdder.addExisting(
              tenantId, account.get(), roleIds, TenantMemberAdder.WEB_INACTIVE_CHECK);
    } else {
      requireNewAccountFields(request);
      // 조회와 추가 사이에 같은 이메일의 계정이 생겼으면 add 가 기존 계정 경로로 간다 — 같은 순서(이미 멤버 → 비활성)·같은 웹 문구를 쓴다.
      added =
          tenantMemberAdder.add(
              tenantId,
              email,
              request.name(),
              request.temporaryPassword(),
              roleIds,
              TenantMemberAdder.WEB_INACTIVE_CHECK);
    }
    UserResponse user = added.user();
    boolean created = added.created();
    audit(
        callerId,
        "MEMBER_ADD",
        user.id(),
        created ? "새 계정을 만들어 멤버로 추가" : "기존 계정을 멤버로 추가",
        Map.of("created", created, "roleIds", List.copyOf(roleIds)));
    // 멤버 추가로 준 역할(ADMIN 포함)도 역할 부여다 — ROLE_ASSIGN 으로 남겨야 「역할·권한」 필터에서 누가 ADMIN 을 줬는지 빠짐없이
    // 찾는다(WD-117).
    // 새 멤버십이라 이 테넌트의 변경 전 역할은 없다.
    auditRoleAssign(callerId, user.id(), List.of(), roleRepository.findByUserId(user.id()));
    return new AddMemberResponse(user.id(), created);
  }

  /**
   * 멤버 추가 전 이메일 존재 확인(WD-751). 웹 멤버 추가 대화상자가 이 판정으로 이름·임시 비밀번호 칸을 보일지 정한다.
   *
   * <p>정규화와 계정 판정은 {@link #addMember} 와 같다 — 둘 다 {@link #normalizeMemberEmail} 로 정규화하고 {@code
   * userRepository.findByUsernameIgnoreCase} 로 같은 계정을 고른다(WD-788). 한쪽만 소문자로 바꾸거나 다른 조회를 쓰면 화면 판정(기존
   * 계정)과 실제 추가 결과(새 계정)가 갈린다. 멤버십 판정은 다르게 한다: 여기서는 {@link #findMemberCandidate} 가 멤버십까지 조회해 상태를 알려
   * 주고, {@link #addMember} 는 {@link TenantMemberAdder#addExisting} 안에서 한 번만 조회해 409 로 거부한다(WD-779).
   * 테넌트 컨텍스트가 없으면 판정하지 않고 실패한다(멤버 여부는 테넌트 기준이고, 컨텍스트 없는 호출에 계정 존재 여부를 알려 주지 않는다). 읽기라 감사 로그는 남기지
   * 않는다.
   */
  @Transactional(readOnly = true)
  public MemberLookupResponse lookupMember(String rawEmail) {
    long tenantId = TenantContext.require("멤버 존재 확인");
    MemberCandidate candidate = findMemberCandidate(normalizeMemberEmail(rawEmail), tenantId);
    if (candidate.account().isEmpty()) {
      return new MemberLookupResponse(MemberLookupResponse.Status.NEW, null, null);
    }
    UserResponse user = candidate.account().get();
    MemberLookupResponse.Status status;
    if (candidate.membership().isEmpty()) {
      // 비멤버에게는 userId 를 싣지 않는다(WD-771) — 웹은 이름만 쓰고, 다른 워크스페이스 계정의 내부 id 를 알려 줄 이유가 없다.
      // 비활성이면 추가가 거부되므로 EXISTING 과 갈라 웹이 미리 막게 한다.
      status =
          user.isActive()
              ? MemberLookupResponse.Status.EXISTING
              : MemberLookupResponse.Status.INACTIVE;
      return new MemberLookupResponse(status, null, user.name());
    }
    status =
        candidate.membership().get().isActive()
            ? MemberLookupResponse.Status.MEMBER
            : MemberLookupResponse.Status.SUSPENDED;
    return new MemberLookupResponse(status, user.id(), user.name());
  }

  /** 멤버 추가·존재 확인 공용 이메일 정규화(trim + 소문자, Locale.ROOT). 새 계정의 username 도 이 값이다. */
  private static String normalizeMemberEmail(String rawEmail) {
    return rawEmail.trim().toLowerCase(Locale.ROOT);
  }

  /**
   * 정규화한 이메일의 계정과 이 테넌트 멤버십(ACTIVE·SUSPENDED). {@link #lookupMember} 용이다 — 계정은 {@link #addMember} 와
   * 같은 {@code findByUsernameIgnoreCase} 로 찾는다(멤버십은 addMember 쪽에서는 {@link TenantMemberAdder} 가 따로
   * 본다).
   */
  private MemberCandidate findMemberCandidate(String normalizedEmail, long tenantId) {
    Optional<UserResponse> account = userRepository.findByUsernameIgnoreCase(normalizedEmail);
    Optional<TenantMembership> membership =
        account.flatMap(u -> membershipRepository.findInTenant(u.id(), tenantId));
    return new MemberCandidate(account, membership);
  }

  /** 이메일 판정 결과 — 계정(없으면 empty)과 이 테넌트 멤버십(비멤버·계정 없음이면 empty). */
  private record MemberCandidate(
      Optional<UserResponse> account, Optional<TenantMembership> membership) {}

  /**
   * 새 계정을 만들 때 이름·임시 비밀번호가 있는지 본다(WD-751). 이름은 null 이거나 보이는 글자가 없으면(WD-2073), 비밀번호는 null 이거나 공백뿐이면
   * 「없음」이다 — 빈 이름으로 계정이 생기지 않게. 빠진 칸마다 필드 오류를 {@code errors} 에 실어 웹이 검증 400 처럼 칸 아래에 보이게 한다(형식 규칙은
   * 값이 있을 때 DTO 가 이미 봤다).
   */
  private static void requireNewAccountFields(AddMemberRequest request) {
    Map<String, String> missing = new LinkedHashMap<>();
    // 폭 없는 문자만인 이름도 「없음」으로 본다 — 가입·프로필과 같은 TextRules 판정 (WD-2073)
    if (!TextRules.hasText(request.name())) {
      missing.put("name", "이름은 필수입니다");
    }
    if (request.temporaryPassword() == null || request.temporaryPassword().isBlank()) {
      missing.put("temporaryPassword", "임시 비밀번호는 필수입니다");
    }
    if (!missing.isEmpty()) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST,
          "NEW_ACCOUNT_FIELDS_REQUIRED",
          "새 계정은 이름과 임시 비밀번호가 필요합니다",
          missing);
    }
  }

  /**
   * 요청 역할이 모두 이 워크스페이스 역할인지 검증하고, 중복을 걸러 요청 순서대로 돌려준다(USER 는 합치지 않는다 — 호출자 {@link #addMember} 가
   * 합친다). 없는 역할이 섞이면 400.
   */
  private Set<Long> validateRequestedRoles(List<Long> requested) {
    Set<Long> ids = new LinkedHashSet<>(requested == null ? List.of() : requested);
    if (!allRolesVisible(ids)) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST, "INVALID_ROLE", "이 워크스페이스에 없는 역할이 포함되어 있습니다");
    }
    return ids;
  }

  /**
   * 요청한 역할 id 가 모두 이 워크스페이스에 있는가 — 멤버 추가(400 INVALID_ROLE)가 쓴다(역할 저장은 잠그며 확인하는 {@link
   * RoleRepository#lockExistingIds}). 역할 조회는 테넌트 RLS 를 받으므로 남의 테넌트 역할 id 도 없는 것으로 본다.
   */
  private boolean allRolesVisible(Collection<Long> roleIds) {
    return roleRepository.findExistingIds(roleIds).containsAll(roleIds);
  }

  /** 현재 테넌트의 기본 USER 역할 id. 없으면 프로비저닝 손상이므로 404 계열 예외. */
  private Long userRoleId() {
    return roleRepository
        .findByName("USER")
        .orElseThrow(() -> RoleNotFoundException.systemRole("USER"))
        .id();
  }

  /** 감사 행위자 username — 감사 테이블 NOT NULL 이라 조회하고, 지워진 계정이면 "unknown". */
  private String actorName(Long callerId) {
    return userRepository.findById(callerId).map(UserResponse::username).orElse("unknown");
  }

  /**
   * 멤버 관리 감사 로그. 행위자 username 은 감사 테이블 NOT NULL 이라 조회해서 넣는다. audit_log.tenant_id 는 GUC 기본값 — 호출
   * 트랜잭션의 현재 테넌트로 기록된다.
   */
  private void audit(
      Long callerId, String action, Long targetUserId, String description, Object metadata) {
    auditLogService.log(
        callerId,
        actorName(callerId),
        action,
        "user",
        String.valueOf(targetUserId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        metadata);
  }

  /**
   * 내 비밀번호 변경. 성공하면 이 사용자의 <b>모든</b> refresh 토큰 패밀리를 폐기한다.
   *
   * <p>왜 전부인가(WD-2 리뷰 지적 2): 임시 비밀번호를 아는 다른 사람(예: 발급한 관리자)이 먼저 로그인해 둔 세션은 변경 뒤에도 refresh 로 표식 없는
   * 토큰을 받아 계속 쓸 수 있었다. 호출자의 패밀리만 남기고 싶어도 이 엔드포인트에서는 알 수 없다 — refresh 쿠키는 {@code Path=/api/v1/auth}
   * 라 여기로 오지 않고 access token 에는 패밀리 클레임이 없다. 그래서 전부 폐기하고, 호출자 세션은 컨트롤러가 새 패밀리를 발급해 쿠키로 이어 준다({@code
   * AuthService#startSessionAfterPasswordChange}). 폐기를 같은 트랜잭션에 두어 "비밀번호는 바뀌었는데 옛 세션은 살아 있는" 중간 상태가
   * 커밋되지 않게 한다.
   */
  @Transactional
  public void changePassword(Long userId, String currentPassword, String newPassword) {
    String storedPassword =
        userRepository.findPasswordById(userId).orElseThrow(UserNotFoundException::new);

    // 현재 비밀번호 불일치 시 400 Bad Request로 명확한 한국어 메시지 반환 (#27). 웹이 같은 400 의 다른 이유와 구분해
    // 현재 비밀번호 칸으로 포커스를 옮기도록 코드(WRONG_CURRENT_PASSWORD)를 함께 싣는다(WD-572).
    if (!passwordEncoder.matches(currentPassword, storedPassword)) {
      throw new WrongCurrentPasswordException();
    }
    // 같은 값으로 "변경" 하면 임시 비밀번호가 그대로인데 변경 강제 표식만 꺼진다 — 웹 스키마만 막으면 API
    // 직접 호출로 강제 변경을 우회할 수 있으므로 서버가 최종 판정한다(리뷰 지적 1). 같은 400 스타일(#27) + 코드(WD-572).
    if (passwordEncoder.matches(newPassword, storedPassword)) {
      throw new SameAsCurrentPasswordException();
    }

    // 임시 비밀번호(첫 로그인 강제 변경)를 바꾼 것인지 — 변경 전 표식으로 판단한다(updatePassword 가 표식을 끈다).
    UserResponse user = userRepository.findById(userId).orElseThrow(UserNotFoundException::new);
    boolean temporary = user.mustChangePassword();
    // 순서 필수(WD-2092): 사용자 행 UPDATE 가 잠금을 잡은 뒤에 폐기해야, 겹친 갱신의 후속 토큰까지 폐기된다.
    userRepository.updatePassword(userId, passwordEncoder.encode(newPassword));
    refreshTokenRepository.revokeAllByUserId(userId);
    // 계정 탈취 뒤 비밀번호를 바꾼 시점을 추적할 수 있게 남긴다(WD-290). 테넌트는 요청의 현재 테넌트(GUC 기본값)다.
    auditLogService.log(
        userId,
        user.username(),
        "PASSWORD_CHANGE",
        "user",
        String.valueOf(userId),
        temporary ? "임시 비밀번호 변경" : "비밀번호 변경",
        null,
        null,
        "SUCCESS",
        null,
        Map.of("temporaryPassword", temporary));
  }

  /**
   * 사용자 역할 전체 교체.
   *
   * <p>잠금 방지 세 가지(서버가 최종 판정, 이 순서로 — 정지·제거의 {@link #assertRemovable} 과 같은 순서):
   *
   * <ol>
   *   <li>자기 자신의 ADMIN 제거 금지(#57) — 400.
   *   <li>워크스페이스 소유자(OWNER)의 ADMIN 제거 금지(WD-282) — 409. 정지·제거를 막는 이유와 같다(소유자가 관리 화면에서 잠김).
   *   <li>이 테넌트의 마지막 활성 ADMIN 에게서 ADMIN 제거 금지(#785) — 409. 정지·제거의 {@link #assertRemovable} 과 같은
   *       규칙({@link #isLastActiveAdmin})이다. 역할 회수도 "활성 ADMIN 수를 줄이는" 변경이기 때문이다.
   * </ol>
   *
   * <p>잠금을 멤버십 조회·판정보다 먼저 잡는 이유: 두 관리자가 서로의 ADMIN 을 동시에 빼거나, 한쪽은 정지·한쪽은 역할 회수를 겹치면, 잠금 없이는 둘 다 "활성
   * ADMIN 2명" 을 보고 통과해 0 명이 된다. setUserActive·removeMember 와 <b>같은</b> 테넌트 잠금이라 세 경로가 서로 직렬화된다.
   *
   * <p>roleIds 가 null 이거나 비어 있으면 USER 만 남긴다(WD-1197) — USER 는 기본 역할이라 요청에 없어도 늘 더해진다. 예전에는 null 이
   * setRoles 에서 NPE(500)를 냈다.
   *
   * <p>역할 범위(WD-116): 실제로 추가·제거되는 역할(현재와 요청의 대칭차)은 호출자 범위 안이어야 한다({@link RoleGrantGuard}) — {@code
   * role:assign} 만 위임받은 사용자가 자기에게 ADMIN 을 붙이거나 다른 관리자의 ADMIN 을 떼던 결함의 수정이다. 위 잠금 방지 판정 <b>뒤에</b> 두는
   * 이유: 기존 400/409 계약을 그대로 유지하고(자기 ADMIN 제거·소유자·마지막 ADMIN), 동시 상호 강등에서 진 쪽이 지금처럼 409 를 받게 하기 위해서다.
   *
   * <p>감사(WD-117): 실제로 역할이 바뀌었으면 ROLE_ASSIGN 감사에 변경 전/후 역할 이름과 추가·제거분을 남긴다 — 누가 ADMIN 을 줬는지 추적할 수
   * 있어야 한다. 전/후는 요청 id 가 아니라 교체 전/후 실제 저장 상태로 계산하고, 차이가 없으면 setUserActive 의 무변경 규칙처럼 기록하지 않는다.
   */
  @Transactional
  public void setUserRoles(Long userId, List<Long> roleIds, Long callerId) {
    setUserRoles(userId, roleIds, null, callerId);
  }

  /** 사용자 역할 동시 편집 충돌 안내(WD-440) — 화면 문구는 웹 EditConflictDialog 가 그리고, 이 문구는 기준 없이 부르는 쪽에 보인다. */
  public static final String ROLES_EDIT_CONFLICT_MESSAGE =
      "다른 관리자가 이 사용자의 역할을 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.";

  /**
   * 화면이 본 역할 목록({@code expectedRoleIds})을 함께 받아, 서버의 지금 역할과 다르면 409 EDIT_CONFLICT 로 거부한다(WD-440).
   *
   * <p>역할 저장은 목록 전체 교체라, 새로고침하지 않은 화면에서 다른 역할 하나를 더해 저장하면 그사이 다른 관리자가 회수한 ADMIN 이 경고 없이 되살아났다. 비교는
   * 아래 테넌트 잠금을 잡은 뒤 읽은 값으로 해, 비교와 교체 사이에 다른 변경이 끼어들 틈이 없다. 나머지 규칙은 {@link #setUserRoles(Long, List,
   * Long)} 문서와 같다.
   */
  @Transactional
  public void setUserRoles(
      Long userId, List<Long> roleIds, List<Long> expectedRoleIds, Long callerId) {
    long tenantId = TenantContext.require("역할 변경");
    userRepository.acquireMemberAdminGuardLock(tenantId);
    // 남의 테넌트 사용자에게 역할을 부여/회수할 수 없다. 존재 확인을 멤버십 확인으로 대체한다.
    TenantMembership membership = requireTenantMember(userId);
    // USER 는 모든 회원의 기본 역할이라 저장 목록에서 뺄 수 없다(WD-1197, addMember 와 같은 규칙) — 요청에 없으면 더한다.
    // 불변 목록(List.of 등)일 수 있어 새 목록으로 복사하고, LinkedHashSet 으로 중복 id 를 걸러 setRoles 에 USER 가 한 번만 간다.
    Long userRoleId = userRoleId();
    Set<Long> requestedSet = new LinkedHashSet<>();
    if (roleIds != null) {
      requestedSet.addAll(roleIds);
    }
    requestedSet.add(userRoleId);
    List<Long> requested = new ArrayList<>(requestedSet);
    // 동시 편집 확인(WD-440) — 잠금 뒤에 읽은 지금 역할과 화면이 본 역할이 다르면 다른 판정보다 먼저 거부한다.
    if (expectedRoleIds != null) {
      Set<Long> current =
          roleRepository.findByUserId(userId).stream()
              .map(RoleResponse::id)
              .collect(Collectors.toSet());
      if (!current.equals(new HashSet<>(expectedRoleIds))) {
        throw new EditConflictException(ROLES_EDIT_CONFLICT_MESSAGE);
      }
    }

    // 이번 변경이 대상의 ADMIN 을 빼는가 — 지금 ADMIN 이고, 요청 목록에 이 테넌트 ADMIN id 가 없을 때.
    Long adminRoleId = roleRepository.findByName("ADMIN").map(RoleResponse::id).orElse(null);
    boolean removesAdmin =
        adminRoleId != null
            && !requested.contains(adminRoleId)
            && userRepository.hasAdminRole(userId);
    if (removesAdmin && userId.equals(callerId)) {
      // 자기 잠금(self-lockout) 방지 (#57) — 기존 400 계약 유지
      throw new IllegalArgumentException("자신의 ADMIN 역할은 제거할 수 없습니다");
    }
    if (removesAdmin && membership.isOwner()) {
      // 소유자 잠금 방지(WD-282) — 정지·제거를 막는 이유(assertRemovable)와 같다. ADMIN 을 빼면 소유자는 이 워크스페이스의 관리 화면과
      // 자기 역할 복구(role:assign)를 잃는데, 다른 ADMIN 이 남아 있으면 마지막 ADMIN 보호는 통과한다. 소유권은 소유권
      // 이전(transferOwnership)으로만 바뀐다 — 이전 뒤 옛 소유자는 OWNER 가 아니라 이 보호를 받지 않는다.
      throw new IllegalStateException("워크스페이스 소유자의 ADMIN 역할은 뺄 수 없습니다");
    }
    if (removesAdmin && isLastActiveAdmin(userId, membership, tenantId)) {
      throw new IllegalStateException("이 워크스페이스의 마지막 활성 ADMIN 에게서 ADMIN 역할을 뺄 수 없습니다");
    }
    // 삭제된 역할 확인(WD-1322) — 동시 편집 충돌(409) 뒤, 역할 범위(403) 판정 앞에 둔다. 보이지 않는 id(지워진 역할·RLS 로 가려진 남의 테넌트
    // 역할)는 위임자에게도 같은 409 라, 화면이 역할 목록을 다시 읽고 이어 저장할 수 있다(리뷰 후속 — 403 이면 같은 거부가 되풀이된다).
    // 남의 테넌트 id 도 「없음」과 구별되지 않아 존재가 새지 않고, 보이는 id 의 범위 판정(fail-closed, WD-116)은 아래에서 그대로 한다.
    // 보이는 역할 행은 이 트랜잭션 끝까지 잠가, 아래 범위 판정·저장 사이에 지워지지 않게 한다(지워지면 외래키 위반이나 위임자 범위 403 으로 샌다).
    if (!roleRepository.lockExistingIds(requested).containsAll(requested)) {
      throw new RoleReferenceGoneException();
    }
    List<RoleResponse> before = roleRepository.findByUserId(userId);
    // USER 자동 추가는 위임자가 정한 변경이 아니라 서버 규칙이므로 범위 판정 대상에서 뺀다(role:assign 만 가진 호출자가 403 을 받지 않게).
    Set<Long> guarded = new HashSet<>(changedRoleIds(before, requested));
    guarded.remove(userRoleId);
    roleGrantGuard.assertCanChangeRoles(callerId, guarded);
    userRepository.setRoles(userId, requested);
    List<RoleResponse> after = roleRepository.findByUserId(userId);
    auditRoleAssign(callerId, userId, before, after);
  }

  /**
   * 이번 교체로 실제로 바뀌는 역할 id(추가 + 제거 = 현재와 요청의 대칭차). 그대로 유지되는 역할은 넣지 않는다 — 대상이 이미 가진 무관한 상위 역할 때문에 위임자가
   * 그 사람의 다른 역할을 못 바꾸는 일이 없게.
   */
  private static Set<Long> changedRoleIds(List<RoleResponse> before, List<Long> requested) {
    Set<Long> current = before.stream().map(RoleResponse::id).collect(Collectors.toSet());
    Set<Long> wanted = new HashSet<>(requested);
    Set<Long> changed = new HashSet<>(wanted);
    changed.removeAll(current); // 추가분
    current.removeAll(wanted); // 제거분
    changed.addAll(current);
    return changed;
  }

  /**
   * 역할 교체 감사(ROLE_ASSIGN). 역할 id 집합으로 차이를 내고, metadata 에는 사람이 읽을 이름을 싣는다. 목록은 findByUserId 의 역할 id
   * 오름차순 그대로라 결정적이다. 차이가 없으면 아무것도 남기지 않는다.
   */
  private void auditRoleAssign(
      Long callerId, Long userId, List<RoleResponse> before, List<RoleResponse> after) {
    ownershipTransferAuditor.logRoleAssign(
        callerId, actorName(callerId), userId, before, after, null);
  }

  /**
   * 이 워크스페이스에서의 멤버십 정지/재활성(WD-2). 전역 계정({@code user.is_active})은 건드리지 않는다 — 한 테넌트 관리자가 다중 소속 사용자의
   * 다른 테넌트 로그인까지 막던 결함의 수정이다.
   */
  @Transactional
  public void setUserActive(Long userId, boolean active, Long callerId) {
    long tenantId = TenantContext.require("멤버십 정지/재활성");
    // 멤버십 조회·마지막 ADMIN 판정보다 먼저 잠근다 — 동시 상호 정지로 활성 ADMIN 0 방지(리뷰 지적 3).
    userRepository.acquireMemberAdminGuardLock(tenantId);
    TenantMembership membership = requireTenantMember(userId);
    if (active == membership.isActive()) {
      return; // 이미 원하는 상태 — 감사 로그도 남기지 않는다
    }
    if (active) {
      assertMemberWithinCallerScope(userId, callerId); // 잠금 규칙(자기·OWNER·마지막 ADMIN)은 정지에만, 범위는 재활성에도
    } else {
      assertRemovable(userId, callerId, membership, tenantId);
    }
    membershipRepository.updateStatus(userId, tenantId, active ? "ACTIVE" : "SUSPENDED");
    if (!active) {
      closeNotificationStreamsAfterCommit(userId, tenantId);
    }
    audit(
        callerId,
        active ? "MEMBER_REACTIVATE" : "MEMBER_SUSPEND",
        userId,
        active ? "멤버십 재활성" : "멤버십 정지",
        null);
  }

  /** 이 워크스페이스에서 제거: 이 테넌트의 user_role + membership 만 삭제. 계정·만든 리소스는 유지. */
  @Transactional
  public void removeMember(Long userId, Long callerId) {
    long tenantId = TenantContext.require("멤버 제거");
    // setUserActive 와 같은 잠금 — 정지와 제거가 섞여 겹쳐도 직렬화된다(리뷰 지적 3).
    userRepository.acquireMemberAdminGuardLock(tenantId);
    TenantMembership membership = requireTenantMember(userId);
    assertRemovable(userId, callerId, membership, tenantId);
    userRepository.deleteRolesInTenant(userId, tenantId);
    membershipRepository.delete(userId, tenantId);
    closeNotificationStreamsAfterCommit(userId, tenantId);
    audit(callerId, "MEMBER_REMOVE", userId, "워크스페이스에서 제거", null);
  }

  /**
   * 정지·제거된 사용자의 <b>이 워크스페이스</b> 알림 스트림(SSE)을 커밋 뒤에 닫는다(WD-187). 열린 연결은 최대 1시간 유지돼, 그동안 정지·제거된 사람에게
   * 이 워크스페이스의 실시간 알림(API 연결 끊김·파이프라인 실행 결과 등)이 계속 갔다. 다른 워크스페이스 연결은 닫지 않는다 — 거기서는 여전히 멤버다.
   *
   * <p>커밋 뒤에 닫는 이유: 마지막 ADMIN 판정 등으로 트랜잭션이 롤백되면 정지·제거는 없던 일인데 연결만 끊기면 안 된다. 닫은 뒤 웹이 재연결하면 구독 엔드포인트의
   * 권한 검사(ACTIVE 멤버십 조인)가 거절한다. 트랜잭션 밖에서 불리는 일은 없지만(@Transactional) 동기화가 없으면 바로 닫는다.
   */
  private void closeNotificationStreamsAfterCommit(Long userId, long tenantId) {
    Runnable close = () -> sseEmitterRegistry.closeUserInTenant(tenantId, userId);
    if (TransactionSynchronizationManager.isSynchronizationActive()) {
      TransactionSynchronizationManager.registerSynchronization(
          new TransactionSynchronization() {
            @Override
            public void afterCommit() {
              close.run();
            }
          });
    } else {
      close.run();
    }
  }
}
