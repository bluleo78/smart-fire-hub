package com.smartfirehub.securitylevel.service;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.DatasetAccessPolicy;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository.GrantRow;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository.GrantSubject;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.ClearanceRoleRow;
import com.smartfirehub.securitylevel.repository.SecurityLevelRepository;
import com.smartfirehub.securitylevel.repository.SystemAdminRole;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * 허용 목록 열람자 판정(WD-1410) — "허용 목록 필수 등급 데이터셋을 실제로 볼 수 있는 사람이 한 명이라도 있는가".
 *
 * <p>항목이 남아 있어도 구성원 0명인 역할, 비활성·정지 계정, 등급 자격이 모자란 사용자는 열람자가 아니다. 그래서 항목 개수가 아니라 후보 사용자별로 열람 판정을 직접
 * 돌려 본다.
 *
 * <p>왜 {@link DatasetAccessPolicy#canView} 를 재사용하는가: 열람 규칙(rank·허용 목록·ADMIN 우회)의 정본은 강제
 * 경로(상세·목록·SQL)가 쓰는 이 함수 하나다. 여기서 규칙을 따로 쓰면 강제 경로와 어긋나 "열람자가 있다고 봤는데 실제로는 아무도 못 보는" 고아를 놓친다.
 *
 * <p>사용자 상태(역할·rank)는 {@code findClearanceRoleRows} 행에서만 만든다 — ACTIVE 멤버십 + 활성 계정의 이 테넌트 역할만 들어오므로
 * 자격 계산({@code findClearanceRow})과 같은 기준이다.
 *
 * <p>이 서비스는 트랜잭션을 열지 않는다. {@link #lockAffectedDatasets} 의 잠금은 호출자 트랜잭션이 끝날 때까지 유지되므로 허용 목록을 줄이는 쓰기와
 * 같은 트랜잭션에서 불러야 의미가 있다.
 */
@Service
@RequiredArgsConstructor
public class DatasetViewerService {

  private final DatasetAccessGrantRepository grantRepository;
  private final DatasetAccessRepository accessRepository;
  private final SecurityLevelRepository levelRepository;

  /**
   * "이렇게 바뀐다면" 가정 — 변경을 실제로 하기 전에 결과를 미리 판정하려고 쓴다.
   *
   * @param excludedGrantId 이 허용 항목이 없다고 가정(없으면 null)
   * @param roleId 아래 두 가정이 걸리는 역할(없으면 null)
   * @param roleLevelId 그 역할의 열람 등급이 이것이라고 가정(없으면 null)
   * @param roleRemoved 그 역할이 없다고 가정 — 역할 행과 그 역할의 허용 항목이 사라진다
   */
  public record ViewerAssumption(
      Long excludedGrantId, Long roleId, Long roleLevelId, boolean roleRemoved) {

    /** 가정 없음 — 현재 상태 그대로. */
    public static ViewerAssumption none() {
      return new ViewerAssumption(null, null, null, false);
    }

    /** 허용 항목 하나가 없다고 가정(항목 제거). */
    public static ViewerAssumption withoutGrant(long grantId) {
      return new ViewerAssumption(grantId, null, null, false);
    }

    /** 역할의 열람 등급이 바뀐다고 가정(역할 자격 변경). */
    public static ViewerAssumption roleLevel(long roleId, long levelId) {
      return new ViewerAssumption(null, roleId, levelId, false);
    }

    /** 역할이 삭제된다고 가정. */
    public static ViewerAssumption roleRemoved(long roleId) {
      return new ViewerAssumption(null, roleId, null, true);
    }
  }

  /**
   * 가정을 적용했을 때 이 데이터셋을 볼 수 있는 사용자가 한 명이라도 있는가.
   *
   * <p>허용 목록 필수 등급이 아니면 열람이 항목이 아니라 등급만으로 정해지므로 항상 true 다. 그 외에는 후보(직접 항목 사용자 ∪ 항목 역할의 구성원 ∪ 등급이
   * ADMIN 우회면 시스템 ADMIN)마다 {@code canView} 를 돌린다. 판정은 호출 시점의 새 읽기다(캐시 금지 — 잠금 뒤 커밋된 변경이 보여야 한다).
   *
   * <p>단일 데이터셋 경로다(항목 제거 판정은 한 스냅샷으로 두 상태를 보는 {@link #removalOrphans} 가 맡는다). 판정 본체는 배치 경로({@link
   * #countOrphaned})와 같은 {@link #evaluate} 를 쓰므로 규칙이 두 벌이 아니다. 이 경로만 {@code excludedGrantId} 가정을
   * 지원한다 — 항목 id 가 필요해 {@code findByDataset} 로 읽는다.
   */
  public boolean hasViewer(long datasetId, ViewerAssumption a) {
    LevelPolicy level = readLevel(datasetId);
    if (!level.allowlistRequired()) {
      return true;
    }
    // 제외 항목은 읽을 때 걸러 낸다 — 배치 스냅샷은 항목 id 를 갖지 않으므로 이 가정은 단일 경로에서만 적용된다.
    DatasetState state =
        stateOf(level, grantRepository.findByDataset(datasetId), a.excludedGrantId());
    Snapshot snap = loadSnapshot(Map.of(datasetId, state), levelRepository.findAll());
    return evaluate(snap, datasetId, a);
  }

  /**
   * 이 허용 항목을 지우면 열람자가 새로 0명이 되는가 — 지금은 볼 사람이 있는데 항목을 빼면 없어질 때만 true(이미 고아면 false, WD-1410).
   *
   * <p>예전에는 {@link #hasViewer} 를 가정 있음·없음으로 두 번 불러 등급·항목·구성원·역할 행을 두 번 읽었다(WD-1410 리뷰 후속). 한 번 읽은
   * 항목으로 「항목 포함」·「항목 제외」 두 상태를 만들고 판정 재료(구성원·ADMIN·역할 행)도 한 번만 읽어 두 판정이 반드시 같은 스냅샷을 보게 한다 — 배치 경로
   * {@link #newlyOrphaned} 와 같은 방식이다. 제외 상태의 후보는 포함 상태 후보의 부분집합이라 포함 상태로 읽은 재료를 그대로 쓴다. 잠금 뒤에 불러야
   * 한다.
   */
  public boolean removalOrphans(long datasetId, long grantId) {
    LevelPolicy level = readLevel(datasetId);
    if (!level.allowlistRequired()) {
      return false; // 등급만으로 열람이 정해져 항목을 지워도 열람자는 그대로다.
    }
    // 항목은 한 번만 읽고 「지금」·「이 항목 제거 뒤」 두 상태를 만든다.
    List<GrantRow> grants = grantRepository.findByDataset(datasetId);
    Snapshot current =
        loadSnapshot(Map.of(datasetId, stateOf(level, grants, null)), levelRepository.findAll());
    Snapshot afterRemoval = current.withStates(Map.of(datasetId, stateOf(level, grants, grantId)));
    ViewerAssumption none = ViewerAssumption.none();
    // 보통은 제거 뒤에도 열람자가 남으므로 제거 뒤 판정을 먼저 한다.
    return !evaluate(afterRemoval, datasetId, none) && evaluate(current, datasetId, none);
  }

  /** 데이터셋의 현재 등급 정의를 새로 읽는다. */
  private LevelPolicy readLevel(long datasetId) {
    Long levelId = levelRepository.findDatasetLevelId(datasetId);
    return levelRepository.findById(levelId).orElseThrow();
  }

  /**
   * 허용 항목 행을 판정 상태(사용자 id·역할 id)로 나눈다. {@code excludedGrantId} 항목은 없는 셈 친다(null 이면 모두 포함) — 단일 데이터셋
   * 경로({@link #hasViewer}·{@link #removalOrphans})가 같은 규칙으로 상태를 만들게 한 곳에 둔다.
   */
  private static DatasetState stateOf(
      LevelPolicy level, List<GrantRow> grants, Long excludedGrantId) {
    Set<Long> users = new HashSet<>();
    Set<Long> roleIds = new HashSet<>();
    for (GrantRow g : grants) {
      if (excludedGrantId != null && excludedGrantId == g.id()) {
        continue;
      }
      if (g.userId() != null) {
        users.add(g.userId());
      } else if (g.roleId() != null) {
        roleIds.add(g.roleId());
      }
    }
    return new DatasetState(level, users, roleIds);
  }

  /** 판정 대상 데이터셋 하나의 상태 — 등급 정의와 (가정 적용 전) 허용 항목의 사용자 id·역할 id. */
  private record DatasetState(LevelPolicy level, Set<Long> users, Set<Long> roleIds) {}

  /**
   * 한 번의 읽기로 모은 판정 재료. 데이터셋 수와 무관한 상수 개의 조회로 만든다.
   *
   * @param states 허용 목록 필수 등급 데이터셋별 상태(일반 등급은 판정에서 빠진다)
   * @param rowsByUser 후보 사용자별 (역할·rank) 행 — 가정 적용 전 원본
   * @param usersByRole 역할 id → 그 역할 행을 가진 사용자(= 활성 구성원. {@code findActiveMemberUserIdsByRoleIds} 와
   *     같은 조인에서 나온다)
   * @param admins 시스템 ADMIN 사용자(어느 등급이든 ADMIN 우회면 후보)
   * @param rankById 등급 id → rank
   */
  private record Snapshot(
      Map<Long, DatasetState> states,
      Map<Long, List<ClearanceRoleRow>> rowsByUser,
      Map<Long, Set<Long>> usersByRole,
      Set<Long> admins,
      Map<Long, Integer> rankById) {

    /** 판정 재료(역할 행·구성원·ADMIN·rank)는 그대로 두고 데이터셋 상태만 바꾼 사본 — 같은 읽기로 다른 가정 상태를 판정할 때 쓴다. */
    Snapshot withStates(Map<Long, DatasetState> newStates) {
      return new Snapshot(newStates, rowsByUser, usersByRole, admins, rankById);
    }
  }

  /**
   * 판정 재료를 읽는다 — 후보 조회는 데이터셋 수와 무관하게 구성원·ADMIN·역할 행 각 한 번이다.
   *
   * <p>구성원 조회는 후보 사용자 집합을 만들기 위한 부트스트랩이고, 데이터셋별 후보는 역할 행에서 다시 파생한다(같은 활성 계정 + ACTIVE 멤버십 + 이 테넌트
   * user_role 조인이라 결과가 같다).
   */
  private Snapshot loadSnapshot(Map<Long, DatasetState> states, List<LevelPolicy> levels) {
    long tenantId = TenantContext.require("허용 목록 열람자 판정");
    Map<Long, Integer> rankById = new HashMap<>();
    for (LevelPolicy l : levels) {
      rankById.put(l.id(), l.rank());
    }
    if (states.isEmpty()) {
      return new Snapshot(states, Map.of(), Map.of(), Set.of(), rankById);
    }
    Set<Long> allUsers = new HashSet<>();
    Set<Long> allRoles = new HashSet<>();
    boolean anyAdminBypass = false;
    for (DatasetState st : states.values()) {
      allUsers.addAll(st.users());
      allRoles.addAll(st.roleIds());
      anyAdminBypass = anyAdminBypass || st.level().adminBypass();
    }
    Set<Long> candidates = new HashSet<>(allUsers);
    candidates.addAll(accessRepository.findActiveMemberUserIdsByRoleIds(allRoles, tenantId));
    Set<Long> admins = Set.of();
    if (anyAdminBypass) {
      admins = accessRepository.findActiveSystemAdminUserIds(tenantId);
      candidates.addAll(admins);
    }
    Map<Long, List<ClearanceRoleRow>> rowsByUser = new HashMap<>();
    Map<Long, Set<Long>> usersByRole = new HashMap<>();
    for (ClearanceRoleRow row : accessRepository.findClearanceRoleRows(candidates, tenantId)) {
      rowsByUser.computeIfAbsent(row.userId(), k -> new ArrayList<>()).add(row);
      usersByRole.computeIfAbsent(row.roleId(), k -> new HashSet<>()).add(row.userId());
    }
    return new Snapshot(states, rowsByUser, usersByRole, admins, rankById);
  }

  /**
   * 판정 본체 — 스냅샷의 한 데이터셋에 가정을 적용했을 때 볼 수 있는 사람이 한 명이라도 있는가. 읽기는 하지 않고 메모리에서만 계산한다.
   *
   * <p>가정 적용: 삭제 역할은 항목에서 빠지고 그 역할 행도 없는 셈, 바뀌는 역할은 rank 를 대체 값으로 본다. 열람 규칙 자체는 {@link
   * DatasetAccessPolicy#canView} 에 맡긴다.
   */
  private boolean evaluate(Snapshot snap, long datasetId, ViewerAssumption a) {
    DatasetState st = snap.states().get(datasetId);
    if (st == null) {
      return true; // 허용 목록 필수가 아닌 데이터셋 — 등급만으로 정해져 항상 열람자가 있다.
    }
    LevelPolicy level = st.level();
    if (!level.allowlistRequired()) {
      return true;
    }
    Set<Long> grantUsers = st.users();
    Set<Long> grantRoles = new HashSet<>(st.roleIds());
    if (a.roleRemoved() && a.roleId() != null) {
      grantRoles.remove(a.roleId());
    }

    Integer assumedRoleRank = null;
    if (a.roleLevelId() != null) {
      assumedRoleRank = snap.rankById().get(a.roleLevelId());
      if (assumedRoleRank == null) {
        throw new IllegalArgumentException("가정한 역할 등급이 이 테넌트에 없다: " + a.roleLevelId());
      }
    }

    // 후보 사용자 — 열람할 수 있는 경로(직접 항목·항목 역할 구성원·ADMIN 우회)에 걸린 사람만.
    Set<Long> candidates = new HashSet<>(grantUsers);
    for (Long roleId : grantRoles) {
      candidates.addAll(snap.usersByRole().getOrDefault(roleId, Set.of()));
    }
    if (level.adminBypass()) {
      candidates.addAll(snap.admins());
    }

    for (Long userId : candidates) {
      List<ClearanceRoleRow> rows = snap.rowsByUser().get(userId);
      if (rows == null) {
        continue; // 역할이 없으면 rank 가 없어 어떤 등급도 못 본다.
      }
      int maxRank = Integer.MIN_VALUE;
      boolean hasRow = false;
      boolean onAllowlist = grantUsers.contains(userId);
      boolean tenantAdmin = false;
      for (ClearanceRoleRow row : rows) {
        boolean isAssumedRole = a.roleId() != null && row.roleId() == a.roleId();
        if (a.roleRemoved() && isAssumedRole) {
          continue; // 삭제되는 역할의 행은 없는 셈.
        }
        int rank = row.rank();
        if (assumedRoleRank != null && isAssumedRole) {
          rank = assumedRoleRank;
        }
        hasRow = true;
        maxRank = Math.max(maxRank, rank);
        onAllowlist = onAllowlist || grantRoles.contains(row.roleId());
        tenantAdmin = tenantAdmin || SystemAdminRole.matches(row.roleName(), row.isSystem());
      }
      if (hasRow && DatasetAccessPolicy.canView(maxRank, onAllowlist, tenantAdmin, level)) {
        return true;
      }
    }
    return false;
  }

  /**
   * 잠근 데이터셋 중 허용 목록 필수 등급인 것만 골라 배치 스냅샷을 만든다. 조회 개수는 데이터셋 수와 무관하다(필수 등급 필터·등급 id·등급
   * 정의·항목·구성원·ADMIN·역할 행 각 한 번). 일반 등급은 항상 열람 가능이라 첫 필터에서 빠져 이후 조회 대상이 아니다.
   */
  private Snapshot loadBatchSnapshot(Collection<Long> datasetIds) {
    Set<Long> requiredIds = levelRepository.findAllowlistRequiredDatasetIds(datasetIds);
    if (requiredIds.isEmpty()) {
      return loadSnapshot(Map.of(), List.of());
    }
    List<LevelPolicy> levels = levelRepository.findAll();
    Map<Long, LevelPolicy> levelById = new HashMap<>();
    for (LevelPolicy l : levels) {
      levelById.put(l.id(), l);
    }
    Map<Long, Long> levelIdByDataset = levelRepository.findDatasetLevelIds(requiredIds);
    Map<Long, Set<GrantSubject>> subjects = grantRepository.findSubjects(requiredIds);
    Map<Long, DatasetState> states = new HashMap<>();
    for (Long id : requiredIds) {
      Long levelId = levelIdByDataset.get(id);
      LevelPolicy level = levelId == null ? null : levelById.get(levelId);
      if (level == null) {
        continue; // 필터와 읽기 사이에 지워진 데이터셋 — 잠금을 쥐고 있어 드물지만 판정 대상이 아니다.
      }
      Set<Long> users = new HashSet<>();
      Set<Long> roleIds = new HashSet<>();
      for (GrantSubject g : subjects.getOrDefault(id, Set.of())) {
        if (g.userId() != null) {
          users.add(g.userId());
        } else if (g.roleId() != null) {
          roleIds.add(g.roleId());
        }
      }
      states.put(id, new DatasetState(level, users, roleIds));
    }
    return loadSnapshot(states, levels);
  }

  /**
   * 이 역할이 바뀌면 열람자 수가 달라질 수 있는 데이터셋을 id 오름차순으로 잠그고 잠근 id 를 돌려준다.
   *
   * <p>영향 집합 = 항목에 (그 역할 ∪ 그 역할의 활성 구성원 본인 ∪ 그 구성원들이 가진 다른 역할) 중 하나가 걸린 데이터셋 — 등급과 무관하다. 구성원이 다른
   * 역할이나 직접 항목으로 열람자일 수 있어, 그 경로의 데이터셋도 같이 잠가야 동시에 줄어드는 쓰기와 서로 직렬화된다. 허용 목록 필수 등급만 잠그면 지금은 일반 등급인
   * 데이터셋이 동시에 허용 목록 필수 등급으로 올라가는 중(changeLevel 은 이미 볼 수 있는 변경자를 시드하지 않는다)에 이 역할이 지워질 때 그 데이터셋이 잠기지
   * 않아 고아가 되므로, 등급을 거르지 않는다. 일반 등급이면 판정이 항상 true 라 세지 않는다. 잠금 순서(id 오름차순)는 항목 제거 쪽과 같아 교착하지 않는다.
   * 판정은 반드시 이 잠금 뒤의 새 읽기로 한다.
   *
   * <p>잔여 위험: 영향 집합은 잠그기 전에 구하므로, 그 계산과 잠금 사이(수 ms)에 다른 운영자가 영향 집합 밖의 항목을 추가하는 조작과 다른 항목을 삭제하는 조작이
   * 겹치면 드물게 고아가 될 수 있다. 구현으로는 막지 않고 런북(docs/runbooks/allowlist-orphan-recovery.md)으로 복구한다.
   */
  public List<Long> lockAffectedDatasets(long roleId) {
    long tenantId = TenantContext.require("허용 목록 영향 데이터셋 잠금");
    Set<Long> members = accessRepository.findActiveMemberUserIdsByRoleIds(Set.of(roleId), tenantId);
    Set<Long> roles = new HashSet<>();
    roles.add(roleId);
    for (ClearanceRoleRow row : accessRepository.findClearanceRoleRows(members, tenantId)) {
      roles.add(row.roleId());
    }
    Set<Long> affected = grantRepository.findDatasetIdsGrantedTo(members, roles);
    return grantRepository.lockDatasetRows(affected);
  }

  /**
   * 가정 때문에 새로 열람자가 0명이 되는 데이터셋 수 — 지금 이미 0명인 데이터셋(이미 고아)은 이번 변경 탓이 아니므로 세지 않는다.
   *
   * <p>판정은 호출 시점의 새 읽기다(캐시 금지). 잠금({@link #lockAffectedDatasets}) 뒤에 불러야 상대 트랜잭션의 커밋된 변경이 반영된다.
   */
  public int countOrphaned(Collection<Long> datasetIds, ViewerAssumption a) {
    if (datasetIds.isEmpty()) {
      return 0;
    }
    return newlyOrphaned(loadBatchSnapshot(datasetIds), a).size();
  }

  /** 스냅샷에서 가정 뒤 열람자가 0명이 되는데 지금은 있는 데이터셋 id — 같은 스냅샷으로 가정 있음·없음을 판정한다(추가 조회 없음). */
  private Set<Long> newlyOrphaned(Snapshot snap, ViewerAssumption a) {
    ViewerAssumption none = ViewerAssumption.none();
    Set<Long> out = new HashSet<>();
    for (Long id : snap.states().keySet()) {
      // 보통은 가정 뒤에도 열람자가 남으므로 가정 있음 판정을 먼저 한다(가정 뒤 0명일 때만 현재 0명(이미 고아)인지 본다).
      if (!evaluate(snap, id, a) && evaluate(snap, id, none)) {
        out.add(id);
      }
    }
    return out;
  }

  /**
   * 이 역할을 지우면 막아야 하는 데이터셋 id — (새로 열람자가 0명이 되는 것) ∪ (이 역할이 허용 목록의 마지막 항목인 것).
   *
   * <p>뒤쪽은 열람자 판정과 별개의 불변식이다. 구성원 0명인 역할이 유일한 항목이면 데이터셋은 이미 고아라 앞쪽 판정에 걸리지 않지만, 삭제는 CASCADE 로 마지막
   * 항목을 지워 허용 목록을 비운다 — removeGrant 가 {@code ALLOWLIST_LAST_ENTRY} 로 막는 상태와 같다. 허용 목록 필수 등급이고 항목이 이
   * 역할 하나뿐일 때만 해당한다. 한 번의 스냅샷으로 둘을 계산한다. 잠금 뒤에 불러야 한다.
   */
  public Set<Long> findBlockedByRoleDeletion(Collection<Long> lockedDatasetIds, long roleId) {
    if (lockedDatasetIds.isEmpty()) {
      return Set.of();
    }
    Snapshot snap = loadBatchSnapshot(lockedDatasetIds);
    Set<Long> blocked = newlyOrphaned(snap, ViewerAssumption.roleRemoved(roleId));
    for (Map.Entry<Long, DatasetState> e : snap.states().entrySet()) {
      DatasetState st = e.getValue();
      if (st.users().isEmpty() && st.roleIds().size() == 1 && st.roleIds().contains(roleId)) {
        blocked.add(e.getKey());
      }
    }
    return blocked;
  }
}
