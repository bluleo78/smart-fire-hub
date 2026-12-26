package com.smartfirehub.securitylevel.service;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.role.exception.RoleNotFoundException;
import com.smartfirehub.role.service.RoleGrantGuard;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.dto.ClearancePreviewResponse;
import com.smartfirehub.securitylevel.dto.RoleClearanceResponse;
import com.smartfirehub.securitylevel.repository.SecurityLevelRepository;
import com.smartfirehub.securitylevel.repository.SecurityLevelRepository.RoleClearanceRow;
import com.smartfirehub.securitylevel.repository.SystemAdminRole;
import com.smartfirehub.securitylevel.service.DatasetViewerService.ViewerAssumption;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 역할의 최대 열람 등급(스펙 §2.3). 자격은 권한 체크박스와 성격이 달라 별도 API·별도 저장(목업 s3 설계 근거). */
@Service
@RequiredArgsConstructor
public class RoleClearanceService {

  /** 화면이 본 등급이 낡았을 때의 안내(WD-2111). 볼 수 없는 등급일 수 있어 등급 이름을 넣지 않는다. */
  private static final String STALE_LEVEL_MESSAGE =
      "그사이 이 역할의 열람 등급이 바뀌었습니다. 지금 등급을 확인한 뒤 다시 저장하세요.";

  private final SecurityLevelRepository levelRepository;
  private final DatasetAccessGuard guard;
  private final SecurityAuditRecorder audit;
  private final RoleGrantGuard roleGrantGuard;
  private final DatasetViewerService viewerService;

  /** 역할 편집 화면용 현재 자격 조회. */
  @Transactional(readOnly = true)
  public RoleClearanceResponse get(long roleId) {
    var role = requireRole(roleId);
    long users = levelRepository.countRoleMembers(roleId);
    return new RoleClearanceResponse(roleId, role.maxSecurityLevelId(), users, isSystemAdmin(role));
  }

  /**
   * 저장 전 영향 미리보기 — 호출자가 이 역할을 보유한 경우 저장 후 잃게 되는 데이터셋 수, 저장 후 최상위 열람 역할 수, 영향 사용자 수. 개수만 반환해 목록으로
   * 존재가 드러나지 않게 한다.
   */
  @Transactional(readOnly = true)
  public ClearancePreviewResponse preview(long roleId, long levelId, Clearance caller) {
    requireRole(roleId);
    // 저장과 같은 범위 검사(WD-444) — 바꿀 수 없는 역할이면 영향 수를 보이기 전에 이유를 알린다(화면은 이 사유를 고르는 즉시 보인다).
    roleGrantGuard.assertCanEditRoleClearance(caller, roleId);
    Map<Long, Integer> rankById = levelRepository.rankById();
    Integer newRoleRank = rankById.get(levelId);
    if (newRoleRank == null) {
      throw levelNotFound();
    }
    long lost = 0;
    if (caller.roleIds().contains(roleId)) {
      // 호출자의 새 rank = 다른 보유 역할 rank 와 새 rank 의 최댓값. 변경 전/후 가시 데이터셋 수 차이가 손실이다.
      int newRank = callerRankAfter(caller, roleId, newRoleRank, rankById);
      long before = visibleCount(caller);
      long after = visibleCount(caller.withRank(newRank));
      lost = Math.max(0, before - after);
    }
    return new ClearancePreviewResponse(
        lost,
        topLevelRoleCountAfter(roleId, levelId, rankById),
        levelRepository.countRoleMembers(roleId));
  }

  /** 규칙: 시스템 ADMIN 고정 / 본인 자격 초과 금지(판단 사항 12 — 현재 자격·새 자격 모두, CR7) / 최상위 열람 역할 ≥ 1(스펙 §2.3 불변식). */
  @Transactional
  public void set(long roleId, long levelId, Clearance caller) {
    set(roleId, levelId, null, caller);
  }

  /**
   * 화면이 본 등급(expectedLevelId)을 함께 받는 저장(WD-2111). 그사이 등급이 바뀌었으면 편집 충돌로 거부해, 보지 못한 값을 덮어쓰지 않는다. null
   * 이면 비교하지 않는다.
   */
  @Transactional
  public void set(long roleId, long levelId, Long expectedLevelId, Clearance caller) {
    var role = requireRole(roleId);
    if (isSystemAdmin(role)) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST,
          "SYSTEM_ADMIN_CLEARANCE_FIXED",
          "시스템 ADMIN 역할의 열람 등급은 최상위로 고정됩니다.");
    }
    LevelPolicy to = levelRepository.findById(levelId).orElseThrow(this::levelNotFound);
    // 현재 자격이 호출자 자격보다 높은 역할은 건드릴 수 없다(코드리뷰 CR7 — Task 11 판단 번복). 막지 않으면 낮은 자격의 role:write
    // 보유자가 상위 역할을 끌어내려 그 역할 보유자들(자기보다 높은 열람자)의 가시성을 마음대로 줄일 수 있다. max_security_level_id 는
    // NOT NULL(V133)이지만 손상 상태면 fail-closed 로 같은 거부를 한다.
    int currentRank =
        role.maxSecurityLevelId() == null
            ? Integer.MAX_VALUE
            : levelRepository
                .findById(role.maxSecurityLevelId())
                .map(LevelPolicy::rank)
                .orElse(Integer.MAX_VALUE);
    // role:write 보유자가 자기 역할을 최상위로 올려 우회하지 못하게 한다.
    if (currentRank > caller.rank() || to.rank() > caller.rank()) {
      throw new CodedApiException(
          HttpStatus.FORBIDDEN,
          "CLEARANCE_ABOVE_OWN",
          "본인 열람 등급보다 높은 등급의 역할은 변경할 수 없고, 그보다 높은 등급을 역할에 지정할 수도 없습니다.");
    }
    // 역할 자체가 호출자 범위 안이어야 한다(WD-444) — 등급 숫자만 보면 자기에게 없는 권한·볼 수 없는 허용 목록이 붙은 역할의 등급을 낮춰
    // 그 보유자들의 열람을 줄일 수 있었다. 권한 변경·삭제와 같은 RoleGrantGuard 규칙을 쓴다.
    roleGrantGuard.assertCanEditRoleClearance(caller, roleId);
    // WD-2111: 권한 검사 뒤에 비교한다(권한 거부가 충돌보다 먼저). 낡은 화면은 아래 잠금·판정 전에 바로 거부한다.
    if (expectedLevelId != null && !expectedLevelId.equals(role.maxSecurityLevelId())) {
      throw new EditConflictException(STALE_LEVEL_MESSAGE);
    }
    if (topLevelRoleCountAfter(roleId, levelId, levelRepository.rankById()) == 0) {
      throw new CodedApiException(
          HttpStatus.CONFLICT, "TOP_LEVEL_ROLE_REQUIRED", "최상위 등급을 열람할 수 있는 역할이 최소 1개 필요합니다.");
    }
    // WD-1410: 등급을 낮추면(새 rank < 현재 rank) 이 역할 구성원이 허용 목록 데이터셋을 못 보게 돼 열람자가 0명이 될 수 있다. 올리기·같은 등급은
    // 열람자를 줄이지 않으므로 검사·잠금을 하지 않는다. 판정 전에 영향 데이터셋을 id 오름차순으로 잠가 항목 제거 등 동시 변경과 직렬화하고, 판정은 잠금 뒤의
    // 새 읽기로 한다. 이미 열람자가 없던 데이터셋은 이번 변경 탓이 아니라 세지 않는다.
    if (to.rank() < currentRank) {
      List<Long> locked = viewerService.lockAffectedDatasets(roleId);
      int orphaned =
          viewerService.countOrphaned(locked, ViewerAssumption.roleLevel(roleId, levelId));
      if (orphaned > 0) {
        throw new CodedApiException(
            HttpStatus.CONFLICT,
            "ROLE_CLEARANCE_ORPHANS_ALLOWLIST",
            "이 역할의 등급을 낮추면 열람할 수 있는 사람이 없어지는 허용 목록 데이터셋이 "
                + orphaned
                + "개 있습니다. 먼저 그 데이터셋의 허용 목록에 다른 대상을 추가하세요.");
      }
    }
    Long from = role.maxSecurityLevelId();
    // WD-2111: 위 비교 뒤에 끼어든 저장은 조건부 UPDATE 가 거른다. 역할 행을 FOR UPDATE 로 먼저 잠그지 않는 이유는 역할 삭제가
    // 데이터셋 → 역할 순으로 잠가, 역할을 먼저 잠그면 교착할 수 있어서다. 실패하면 트랜잭션이 되돌아가고 감사도 남지 않는다.
    if (expectedLevelId == null) {
      levelRepository.updateRoleMaxLevel(roleId, levelId);
    } else if (!levelRepository.updateRoleMaxLevelIfCurrent(roleId, expectedLevelId, levelId)) {
      throw new EditConflictException(STALE_LEVEL_MESSAGE);
    }
    audit.record(
        caller.userId(),
        "ROLE_CLEARANCE_CHANGE",
        "role",
        String.valueOf(roleId),
        role.name(),
        Map.of("fromLevelId", from, "toLevelId", levelId));
  }

  private CodedApiException levelNotFound() {
    return new CodedApiException(
        HttpStatus.BAD_REQUEST, "SECURITY_LEVEL_NOT_FOUND", "보안 등급을 찾을 수 없습니다.");
  }

  /** 주어진 자격으로 볼 수 있는 데이터셋 수(임시 TEMP 제외 — 목록과 같은 기준, WD-1484). */
  private long visibleCount(Clearance c) {
    return levelRepository.countDatasets(guard.visibility(c));
  }

  /** 이 역할의 자격만 바꿨을 때 호출자의 새 rank = (나머지 보유 역할들의 rank, 새 rank) 의 최댓값. */
  private int callerRankAfter(
      Clearance caller, long roleId, int newRoleRank, Map<Long, Integer> rankById) {
    int max = newRoleRank;
    for (var r : levelRepository.findRoleLevels()) {
      if (caller.roleIds().contains(r.roleId()) && r.roleId() != roleId) {
        max = Math.max(max, rankById.get(r.levelId()));
      }
    }
    return max;
  }

  /** 이 역할을 levelId 로 바꾼 뒤 최상위 등급을 열람할 수 있는 역할 수. */
  private long topLevelRoleCountAfter(long roleId, long levelId, Map<Long, Integer> rankById) {
    int topRank = levelRepository.findTop().rank();
    long count = 0;
    for (var r : levelRepository.findRoleLevels()) {
      long lv = r.roleId() == roleId ? levelId : r.levelId();
      if (rankById.get(lv) == topRank) {
        count++;
      }
    }
    return count;
  }

  private RoleClearanceRow requireRole(long roleId) {
    return levelRepository.findRoleClearanceRow(roleId).orElseThrow(RoleNotFoundException::new);
  }

  private static boolean isSystemAdmin(RoleClearanceRow r) {
    return SystemAdminRole.matches(r.name(), r.isSystem());
  }
}
