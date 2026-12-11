package com.smartfirehub.role.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.permission.repository.PermissionRepository;
import com.smartfirehub.role.dto.RoleResponse;
import com.smartfirehub.role.exception.RoleNotFoundException;
import com.smartfirehub.role.repository.RoleRepository;
import com.smartfirehub.securitylevel.service.DatasetViewerService;
import com.smartfirehub.user.repository.UserRepository;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * {@link RoleService#deleteRole} 의 삭제 행 수 판정을 순수 단위 테스트로 검증한다(WD-582).
 *
 * <p>동시 삭제에서 진 요청은 사전 조회(findById)는 통과하지만 실제 삭제는 0행이다. 그 경로를 DB 경합 없이 결정적으로 재현하려고 리포지토리를 Mock 으로 두고
 * 0행을 돌려준다 — 실제 경합은 {@code
 * RoleAuditServiceTest#concurrentDeleteRole_onlyOneSucceeds_andWritesSingleAudit} 가 검증한다.
 */
@ExtendWith(MockitoExtension.class)
class RoleServiceDeleteUnitTest {

  private static final long ROLE_ID = 42L;
  private static final long CALLER_ID = 7L;

  @Mock private RoleRepository roleRepository;
  @Mock private PermissionRepository permissionRepository;
  @Mock private DatasetViewerService viewerService;
  @Mock private UserRepository userRepository;
  @Mock private AuditLogService auditLogService;
  @Mock private RoleGrantGuard roleGrantGuard;

  @InjectMocks private RoleService roleService;

  /** 사전 검사를 모두 통과하는 사용자 정의 역할 — 삭제 행 수만 결과를 가르게 한다. */
  private void givenDeletableRole() {
    when(roleRepository.findById(ROLE_ID))
        .thenReturn(Optional.of(new RoleResponse(ROLE_ID, "TEMP", "임시", false)));
    // 영향 데이터셋 잠금 → 열람자 판정(WD-1410) — 고아가 생기지 않는 상황으로 둔다.
    when(viewerService.lockAffectedDatasets(ROLE_ID)).thenReturn(List.of());
    when(viewerService.findBlockedByRoleDeletion(eq(List.of()), eq(ROLE_ID))).thenReturn(Set.of());
    when(permissionRepository.findByRoleId(ROLE_ID)).thenReturn(List.of());
    when(roleRepository.findUserIdsByRoleId(ROLE_ID)).thenReturn(List.of());
  }

  /** 0행 삭제(다른 요청이 먼저 지움)는 404 로 거부하고 ROLE_DELETE 감사를 남기지 않는다. */
  @Test
  void deleteRole_zeroRowsDeleted_throwsNotFound_andWritesNoAudit() {
    givenDeletableRole();
    when(roleRepository.deleteById(ROLE_ID)).thenReturn(0);

    assertThatThrownBy(() -> roleService.deleteRole(ROLE_ID, CALLER_ID))
        .isInstanceOf(RoleNotFoundException.class);

    verify(auditLogService, never())
        .log(any(), any(), any(), any(), any(), any(), any(), any(), any(), any(), any());
  }

  /** WD-1410 — 열람자가 0명이 되는 데이터셋이 있으면 409 로 거부하고 삭제·감사를 하지 않는다. 잠금은 판정보다 먼저 한다. */
  @Test
  void deleteRole_orphaningDatasets_throwsConflict_andDeletesNothing() {
    when(roleRepository.findById(ROLE_ID))
        .thenReturn(Optional.of(new RoleResponse(ROLE_ID, "TEMP", "임시", false)));
    when(viewerService.lockAffectedDatasets(ROLE_ID)).thenReturn(List.of(10L, 11L));
    when(viewerService.findBlockedByRoleDeletion(eq(List.of(10L, 11L)), eq(ROLE_ID)))
        .thenReturn(Set.of(10L, 11L));

    assertThatThrownBy(() -> roleService.deleteRole(ROLE_ID, CALLER_ID))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.code()).isEqualTo("ROLE_SOLE_ALLOWLIST_ENTRY");
              assertThat(e.getMessage())
                  .isEqualTo(
                      "이 역할을 지우면 열람할 수 있는 사람이 없어지거나 허용 목록이 비는 데이터셋이 2개 있어 삭제할 수 없습니다. 먼저 허용 목록에 열람할 수 있는 다른 항목을 추가하세요.");
            });

    verify(roleRepository, never()).deleteById(anyLong());
    verify(auditLogService, never())
        .log(any(), any(), any(), any(), any(), any(), any(), any(), any(), any(), any());
  }

  /** 1행 삭제(이 요청이 지움)는 ROLE_DELETE 감사를 정확히 한 번 남긴다. */
  @Test
  void deleteRole_oneRowDeleted_writesSingleAudit() {
    givenDeletableRole();
    when(roleRepository.deleteById(ROLE_ID)).thenReturn(1);
    when(userRepository.findById(CALLER_ID)).thenReturn(Optional.empty());

    roleService.deleteRole(ROLE_ID, CALLER_ID);

    verify(auditLogService, times(1))
        .log(
            eq(CALLER_ID),
            anyString(),
            eq("ROLE_DELETE"),
            eq("role"),
            eq(String.valueOf(ROLE_ID)),
            anyString(),
            any(),
            any(),
            eq("SUCCESS"),
            any(),
            any());
    verify(roleGrantGuard).assertCanDeleteRole(anyLong(), anyLong());
  }

  /** WD-1410 — 영향 데이터셋 잠금이 판정보다 먼저이고, 판정에는 잠근 데이터셋과 삭제할 역할 id 가 넘어간다. */
  @Test
  void deleteRole_locksBeforeJudging_withLockedDatasetsAndRoleId() {
    givenDeletableRole();
    when(roleRepository.deleteById(ROLE_ID)).thenReturn(1);
    when(userRepository.findById(CALLER_ID)).thenReturn(Optional.empty());

    roleService.deleteRole(ROLE_ID, CALLER_ID);

    InOrder order = inOrder(viewerService);
    order.verify(viewerService).lockAffectedDatasets(ROLE_ID);
    order.verify(viewerService).findBlockedByRoleDeletion(List.of(), ROLE_ID);
  }
}
