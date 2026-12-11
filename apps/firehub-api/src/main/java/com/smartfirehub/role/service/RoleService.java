package com.smartfirehub.role.service;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.permission.dto.PermissionResponse;
import com.smartfirehub.permission.repository.PermissionRepository;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.role.dto.RoleDetailResponse;
import com.smartfirehub.role.dto.RoleGrantBlockResponse;
import com.smartfirehub.role.dto.RoleResponse;
import com.smartfirehub.role.exception.RoleNotFoundException;
import com.smartfirehub.role.exception.SystemRoleModificationException;
import com.smartfirehub.role.repository.RoleRepository;
import com.smartfirehub.securitylevel.service.DatasetViewerService;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeSet;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 역할 CRUD·역할 권한 설정 서비스.
 *
 * <p>변경 작업(생성·수정·삭제·권한 설정)은 감사 로그를 남긴다(WD-117) — 누가 어떤 역할의 권한을 바꿨는지 관리자가 추적할 수 있어야 하기 때문이다. 멤버 관리
 * 감사(UserService.audit)와 같은 테넌트 감사 경로(AuditLogService, audit_log.tenant_id = 현재 GUC)를 쓰고, 변경과 같은
 * 트랜잭션에 기록해 롤백되면 감사도 남지 않는다.
 */
@Service
@RequiredArgsConstructor
public class RoleService {

  private final RoleRepository roleRepository;
  private final PermissionRepository permissionRepository;
  private final DatasetViewerService viewerService;
  private final UserRepository userRepository;
  private final AuditLogService auditLogService;
  private final RoleGrantGuard roleGrantGuard;

  @Transactional(readOnly = true)
  public List<RoleResponse> getAllRoles() {
    return roleRepository.findAll();
  }

  /**
   * 호출자가 부여할 수 없는 역할과 그 까닭(WD-291). 멤버 추가 화면이 범위 밖 역할 체크박스를 미리 잠그는 데 쓴다 — 판정은 실제 부여와 같은 {@link
   * RoleGrantGuard} 가 한다.
   */
  @Transactional(readOnly = true)
  public List<RoleGrantBlockResponse> getGrantBlockedRoles(long callerId) {
    return roleGrantGuard.findGrantBlockedRoles(callerId).stream()
        .map(b -> new RoleGrantBlockResponse(b.roleId(), b.code(), b.message()))
        .toList();
  }

  @Transactional(readOnly = true)
  public RoleDetailResponse getRoleById(Long id) {
    RoleResponse role = roleRepository.findById(id).orElseThrow(RoleNotFoundException::new);
    List<PermissionResponse> permissions = permissionRepository.findByRoleId(id);
    // 수정 시각은 웹이 이름·설명 저장의 편집 기준 버전으로 돌려보낸다(WD-575).
    return new RoleDetailResponse(
        role.id(),
        role.name(),
        role.description(),
        role.isSystem(),
        permissions,
        roleRepository.findUpdatedAtById(id));
  }

  /** 역할 생성. 성공하면 ROLE_CREATE 감사(행위자 = callerId)를 남긴다. */
  @Transactional
  public RoleResponse createRole(String name, String description, Long callerId) {
    assertNameAvailable(name);
    RoleResponse created = roleRepository.save(name, description);
    audit(
        callerId,
        "ROLE_CREATE",
        created.id(),
        "역할 생성: " + created.name(),
        roleSnapshot(created.name(), created.description()));
    return created;
  }

  /** 같은 이름의 역할이 이미 있으면 생성·수정 모두 같은 문구의 400 으로 거부한다(WD-279). */
  private void assertNameAvailable(String name) {
    if (roleRepository.existsByName(name)) {
      throw new IllegalArgumentException("이미 존재하는 역할 이름입니다: " + name);
    }
  }

  /**
   * 역할 이름·설명 수정. 성공하면 ROLE_UPDATE 감사에 변경 전/후 값을 남긴다.
   *
   * <p>판정 순서는 역할 없음(404) → 편집 충돌(409, WD-575) → 변경 없음(아무것도 하지 않음) → 시스템 역할(400) → 범위(403, WD-284) →
   * 이름 중복(400) 이다.
   *
   * <p>이름·설명이 둘 다 그대로면 감사를 남기지 않는다 — 멤버십 정지/재활성의 "이미 원하는 상태면 기록 없음" 규칙과 같다. 화면은 저장 버튼을 누를 때마다 같은
   * 값으로 PUT 할 수 있어, 기록하면 실제 변경과 구분되지 않는 잡음 행이 쌓인다.
   */
  @Transactional
  public void updateRole(Long id, String name, String description, Long callerId) {
    updateRole(id, name, description, null, callerId);
  }

  /** 이름·설명 편집 충돌 안내(WD-575) — 웹은 코드로 충돌 창을 띄우고, 코드를 모르는 호출부는 이 문구를 그대로 보인다. */
  public static final String EDIT_CONFLICT_MESSAGE =
      "다른 관리자가 이 역할의 이름·설명을 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.";

  /**
   * 화면이 편집을 시작할 때 읽은 수정 시각({@code expectedUpdatedAt})을 함께 받아, 지금 수정 시각과 다르면 409 EDIT_CONFLICT 로
   * 거부한다(WD-575).
   *
   * <p>이름·설명 저장은 두 칸 전체 교체라, 새로고침하지 않은 화면에서 설명만 바꿔 저장하면 그사이 다른 관리자가 바꾼 이름이 옛 이름으로 조용히 되돌아갔다. 비교는 역할
   * 행 잠금을 잡은 뒤 읽은 값으로 한다 — 동시 저장 둘이 같은 버전으로 통과하지 못한다. {@code expectedUpdatedAt} 이 null 이면 비교하지 않는다.
   * 나머지 규칙은 {@link #updateRole(Long, String, String, Long)} 문서와 같다.
   */
  @Transactional
  public void updateRole(
      Long id, String name, String description, LocalDateTime expectedUpdatedAt, Long callerId) {
    // 행 잠금을 잡고 수정 시각을 읽는다 — 행이 없으면(삭제됐거나 다른 테넌트, RLS) 404. 잠금은 트랜잭션 끝까지 유지된다.
    LocalDateTime currentUpdatedAt =
        roleRepository.lockUpdatedAtById(id).orElseThrow(RoleNotFoundException::new).updatedAt();
    // 편집 충돌은 「변경 없음」보다 먼저 본다 — 낡은 화면의 저장은 무엇이 바뀌었든 최신 값을 다시 보게 한다(차트·쿼리와 같은 순서).
    EditConflictException.check(expectedUpdatedAt, currentUpdatedAt, EDIT_CONFLICT_MESSAGE);
    // 변경 판정·감사의 변경 전 값은 잠금 뒤에 읽는다 — 잠금 전 값은 동시 저장과 겹치면 남의 변경을 이 저장의 변경으로 잘못 기록한다.
    RoleResponse role = roleRepository.findById(id).orElseThrow(RoleNotFoundException::new);

    // 설명은 빈 문자열과 null 을 같게 본다 — 화면은 빈 설명을 보내지 않고(undefined → null), API·AI 로 만든 역할은 "" 로 저장될 수 있다.
    if (Objects.equals(role.name(), name)
        && Objects.equals(blankToNull(role.description()), blankToNull(description))) {
      return; // 실제 변경 없음 — 쓰기·범위 판정·감사 모두 생략(화면이 같은 값으로 다시 저장해도 막히지 않게)
    }

    // WD-284: 시스템 역할(ADMIN·USER)은 이름뿐 아니라 설명도 바꿀 수 없다 — 화면은 두 칸을 모두 잠그는데 서버가 설명을 받아 주면, 위임자가
    // ADMIN 설명을 「사용하지 않는 옛 역할」로 바꿔 관리자를 속일 수 있다.
    if (role.isSystem()) {
      throw new SystemRoleModificationException("시스템 역할의 이름·설명은 바꿀 수 없습니다: " + role.name());
    }

    // WD-284: role:write 만 위임받은 사용자가 자기보다 높은 역할의 이름·설명을 바꿔 관리자를 속이지 못하게 — 삭제와 같은 범위 검사를 쓰기 전에 한다.
    roleGrantGuard.assertCanEditRole(callerId, id);

    // 다른 역할이 쓰는 이름으로 바꾸면 DB 유일 제약 오류 대신 생성과 같은 400 안내를 준다.
    if (!role.name().equals(name) && roleRepository.existsByName(name)) {
      throw new IllegalArgumentException("이미 존재하는 역할 이름입니다: " + name);
    }
    // 이름을 바꿀 때만 생성과 같은 중복 검사를 한다(WD-279) — 그대로 두고 설명만 바꾸는 저장을 자기 이름과의 중복으로 막지 않기 위해서다.
    // DB 유니크 제약도 있지만 그 409 는 「이미 같은 값이 있어…」라 어느 칸이 문제인지 알 수 없어, 생성과 같은 문구로 먼저 안내한다.
    if (!role.name().equals(name)) {
      assertNameAvailable(name);
    }

    roleRepository.update(id, name, description);
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("before", roleSnapshot(role.name(), role.description()));
    metadata.put("after", roleSnapshot(name, description));
    audit(callerId, "ROLE_UPDATE", id, "역할 수정: " + name, metadata);
  }

  /**
   * 역할 삭제. 성공하면 ROLE_DELETE 감사를 남긴다 — 행이 사라지므로 이름·설명과 함께 지워질 권한 코드·이 역할을 가졌던 사용자 id 를 metadata 에
   * 보존한다. 거부 경로는 기록하지 않는다.
   *
   * <p>권한 범위(WD-141): 삭제는 그 역할을 가진 모든 사람에게서 한꺼번에 회수하는 것과 같으므로, ADMIN 이 아닌 호출자는 자기 범위 안의 역할(권한 ⊆ 자기
   * 권한, 등급 ≤ 자기 등급, 허용 목록 데이터셋은 자기가 열람 가능)만 지울 수 있다({@link RoleGrantGuard#assertCanDeleteRole}). 판정
   * 순서는 역할 없음(404) → 시스템 역할(400) → 범위(403) → 유일 허용 항목(409) 이다 — 앞의 두 계약은 그대로 두고, 범위 판정은 어떤 쓰기·잠금보다
   * 먼저 한다.
   */
  @Transactional
  public void deleteRole(Long id, Long callerId) {
    RoleResponse role = roleRepository.findById(id).orElseThrow(RoleNotFoundException::new);

    if (role.isSystem()) {
      throw new SystemRoleModificationException("Cannot delete system role: " + role.name());
    }

    // WD-141: role:delete 만 위임받은 사용자가 자기보다 높은 역할을 지워 보유자 전원에게서 빼앗지 못하게 — 회수와 같은 범위 검사를 쓰기 전에 한다.
    roleGrantGuard.assertCanDeleteRole(callerId, id);

    // 판단 사항 14 / WD-1410: 이 역할을 지우면(ON DELETE CASCADE 로 항목·구성원 연결이 함께 사라진다) 허용 목록 필요 데이터셋을 볼 수 있는
    // 사람이 한 명도 없게 되는지를 항목 개수가 아니라 열람자 판정으로 본다. 구성원 0명인 역할 항목은 열람자가 아니고, 이 역할이 항목이 아니어도
    // 구성원의 기밀 자격이 이 역할에서 왔다면 삭제로 열람자가 사라진다.
    // 후속 F4: 판정 전에 영향 데이터셋(이 역할·구성원 본인·구성원의 다른 역할이 항목으로 걸린 것, 등급 무관)을 id 오름차순으로 잠가, 같은 데이터셋의
    // 허용 항목 제거(removeGrant — 같은 행 FOR UPDATE)·등급 변경·다른 역할 경로의 변경과 직렬화한다. 잠금 없이 판정하면 동시 변경의 미커밋 결과를
    // 못 봐 둘 다 통과해 데이터셋이 고아가 된다. 판정(findBlockedByRoleDeletion)은 잠금 뒤의 새 문장이라야 상대의 커밋이 보인다. 이미 열람자가
    // 없던 데이터셋은 이번 삭제 탓이 아니라 세지 않되, 이 역할이 마지막 항목이면 센다.
    List<Long> locked = viewerService.lockAffectedDatasets(id);
    // 열람자 판정 외에, 이 역할이 허용 목록의 마지막 항목인 데이터셋(이미 열람자 0명이어도)도 막는다 — 삭제의 CASCADE 가 마지막 항목을 지워 허용 목록을
    // 비우기 때문이며 removeGrant 의 ALLOWLIST_LAST_ENTRY 불변식과 같다. 둘의 합집합을 한 번의 스냅샷 읽기로 계산한다.
    int blocked = viewerService.findBlockedByRoleDeletion(locked, id).size();
    if (blocked > 0) {
      throw new CodedApiException(
          HttpStatus.CONFLICT,
          "ROLE_SOLE_ALLOWLIST_ENTRY",
          "이 역할을 지우면 열람할 수 있는 사람이 없어지거나 허용 목록이 비는 데이터셋이 "
              + blocked
              + "개 있어 삭제할 수 없습니다. 먼저 허용 목록에 열람할 수 있는 다른 항목을 추가하세요.");
    }

    // 삭제는 role_permission·user_role 을 CASCADE 로 함께 지운다 — 누가 어떤 권한을 잃었는지 재구성할 수 있게 지우기 전에 권한과 사용자를
    // 담는다.
    Map<String, Object> metadata = roleSnapshot(role.name(), role.description());
    metadata.put("permissions", List.copyOf(permissionCodes(id)));
    metadata.put("affectedUserIds", roleRepository.findUserIdsByRoleId(id));
    // WD-582: 동시 삭제에서 진 요청은 위 findById 는 통과(커밋된 옛 행)했지만, 여기서 이긴 요청의 행 잠금을 기다린 뒤 0행을 지운다.
    // 0행이면 다른 요청이 이미 지운 것이므로 404 로 거부하고 감사를 남기지 않는다 — 예외로 트랜잭션도 롤백돼 중복 ROLE_DELETE 가 쌓이지 않는다.
    if (roleRepository.deleteById(id) == 0) {
      throw new RoleNotFoundException();
    }
    audit(callerId, "ROLE_DELETE", id, "역할 삭제: " + role.name(), metadata);
  }

  /**
   * 역할 권한 전체 교체. 실제로 권한이 바뀌었으면 ROLE_PERMISSIONS_UPDATE 감사에 추가·제거된 권한 코드를 남긴다.
   *
   * <p>차이는 요청 id 가 아니라 교체 전/후 실제 저장 상태(권한 코드)로 계산한다 — 요청에 중복 id 가 섞여도, 같은 목록을 다시 보내도 정확하다. 추가·제거가
   * 모두 없으면 감사를 남기지 않는다(멤버십 정지/재활성과 같은 무변경 규칙).
   *
   * <p>권한 범위(WD-116): 새로 <b>추가</b>되는 권한은 호출자가 가진 것이어야 한다({@link RoleGrantGuard}) — {@code
   * role:write} 만 가진 사용자가 자기 역할에 아무 권한이나 붙여 권한을 올리던 결함의 수정이다. 그리고 권한이 실제로 바뀌면(추가든 제거든) 역할 자체가 삭제와
   * 같은 범위 안이어야 한다(WD-285) — 범위 밖 상위 역할의 권한을 전부 빼 보유자를 무력화하던 결함의 수정이다. 판정은 쓰기 <b>전에</b> 한다 — 쓰고 나서
   * 보면 호출자가 자기 역할에 방금 붙인 권한이 "이미 가진 권한" 으로, 다 뺀 역할이 "빈 권한(범위 안)" 으로 보여 검사가 무력해진다.
   */
  @Transactional
  public void setRolePermissions(Long roleId, List<Long> permissionIds, Long callerId) {
    setRolePermissions(roleId, permissionIds, null, callerId);
  }

  /** 역할 권한 동시 편집 충돌 안내(WD-440). */
  public static final String PERMISSIONS_EDIT_CONFLICT_MESSAGE =
      "다른 관리자가 이 역할의 권한을 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.";

  /**
   * 화면이 본 권한 목록({@code expectedPermissionIds})을 함께 받아, 서버의 지금 권한과 다르면 409 EDIT_CONFLICT 로
   * 거부한다(WD-440).
   *
   * <p>권한 저장은 목록 전체 교체라, 새로고침하지 않은 화면에서 다른 권한 하나를 더해 저장하면 그사이 회수한 권한이 경고 없이 되살아났다. 비교는 역할 행 잠금을 잡은
   * 뒤 읽은 값으로 한다. 나머지 규칙은 {@link #setRolePermissions(Long, List, Long)} 문서와 같다.
   */
  @Transactional
  public void setRolePermissions(
      Long roleId, List<Long> permissionIds, List<Long> expectedPermissionIds, Long callerId) {
    // 동시 교체가 같은 "변경 전"을 읽어 감사 차이가 틀어지지 않게 역할 단위로 직렬화한다.
    roleRepository.lockById(roleId);
    RoleResponse role = roleRepository.findById(roleId).orElseThrow(RoleNotFoundException::new);

    if (role.isSystem()) {
      throw new SystemRoleModificationException(
          "Cannot modify permissions of system role: " + role.name());
    }

    // 플랫폼(운영자) 평면 권한은 테넌트 토큰으로 쓸 수 없어 워크스페이스 역할에 넣어도 효과가 없다 — 저장된 것처럼 보이지 않게 거부한다(WD-280).
    if (permissionRepository.existsInCategory(permissionIds, PermissionService.PLATFORM_CATEGORY)) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST,
          "PLATFORM_PERMISSION_NOT_ASSIGNABLE",
          "운영자 전용 권한(테넌트 생성·조회·정지 등)은 워크스페이스 역할에 넣을 수 없습니다.");
    }

    TreeSet<String> before = permissionCodes(roleId);
    // 동시 편집 확인(WD-440) — 잠금 뒤에 읽은 지금 권한과 화면이 본 권한이 다르면 범위 판정보다 먼저 거부한다.
    if (expectedPermissionIds != null
        && !before.equals(
            new TreeSet<>(permissionRepository.findCodesByIds(expectedPermissionIds)))) {
      throw new EditConflictException(PERMISSIONS_EDIT_CONFLICT_MESSAGE);
    }
    Set<String> requested = new HashSet<>(permissionRepository.findCodesByIds(permissionIds));
    Set<String> adding = new HashSet<>(requested);
    adding.removeAll(before);
    // 권한이 실제로 바뀔 때만 역할 범위를 본다(WD-285 — 이유는 assertCanEditRolePermissions 문서). 변경 없는 저장은 판정할 것이 없다.
    if (!requested.equals(before)) {
      roleGrantGuard.assertCanEditRolePermissions(callerId, roleId);
    }
    roleGrantGuard.assertCanAddPermissions(callerId, adding);
    roleRepository.setPermissions(roleId, permissionIds);
    TreeSet<String> after = permissionCodes(roleId);

    TreeSet<String> added = new TreeSet<>(after);
    added.removeAll(before);
    TreeSet<String> removed = new TreeSet<>(before);
    removed.removeAll(after);
    if (added.isEmpty() && removed.isEmpty()) {
      return; // 실제 변경 없음 — 감사 생략
    }
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("role", role.name());
    metadata.put("added", List.copyOf(added));
    metadata.put("removed", List.copyOf(removed));
    audit(callerId, "ROLE_PERMISSIONS_UPDATE", roleId, "역할 권한 변경: " + role.name(), metadata);
  }

  /** 역할에 현재 붙은 권한 코드(정렬) — 감사 metadata 를 결정적으로 만들기 위해 TreeSet 으로 모은다. */
  private TreeSet<String> permissionCodes(Long roleId) {
    TreeSet<String> codes = new TreeSet<>();
    permissionRepository.findByRoleId(roleId).forEach(p -> codes.add(p.code()));
    return codes;
  }

  /** 역할 이름·설명 스냅샷. 설명은 null 일 수 있어 Map.of(null 금지) 대신 LinkedHashMap 을 쓴다. */
  private static Map<String, Object> roleSnapshot(String name, String description) {
    Map<String, Object> snapshot = new LinkedHashMap<>();
    snapshot.put("name", name);
    snapshot.put("description", description);
    return snapshot;
  }

  /**
   * 역할 관리 감사 로그(resource = role, resourceId = 역할 id). 행위자 username 은 감사 테이블 NOT NULL 이라 조회해서 넣는다 —
   * UserService.audit 와 같은 방식이다. audit_log.tenant_id 는 GUC 기본값이라 호출 트랜잭션의 현재 테넌트로 기록된다.
   */
  private void audit(
      Long callerId, String action, Long roleId, String description, Object metadata) {
    String callerName =
        userRepository.findById(callerId).map(UserResponse::username).orElse("unknown");
    auditLogService.log(
        callerId,
        callerName,
        action,
        "role",
        String.valueOf(roleId),
        description,
        null,
        null,
        "SUCCESS",
        null,
        metadata);
  }

  /** 빈 문자열(공백만 포함)을 null 로 — 설명의 "없음" 표현을 하나로 맞춰 비교한다. */
  private static String blankToNull(String value) {
    return value == null || value.isBlank() ? null : value;
  }
}
