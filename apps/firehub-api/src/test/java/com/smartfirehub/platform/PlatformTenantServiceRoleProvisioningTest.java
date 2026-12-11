package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.storage.external.DataStoreProvisioningException;
import com.smartfirehub.global.exception.FieldValidationException;
import com.smartfirehub.global.tenant.TenantPipelineRoleProvisioner;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.platform.dto.TenantSummaryResponse;
import com.smartfirehub.platform.repository.PlatformTenantRepository;
import com.smartfirehub.platform.service.PlatformAuditRecorder;
import com.smartfirehub.platform.service.PlatformTenantService;
import com.smartfirehub.platform.service.TenantDataStoreSetupService;
import com.smartfirehub.platform.service.TenantDataStoreSetupService.SetupOutcome;
import com.smartfirehub.platform.service.TenantScheduleResumer;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.time.LocalDateTime;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentMatchers;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Mockito;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * 테넌트 생성이 <b>파이프라인 실행 롤까지 만들고 끝나는지</b> 고정한다(#680).
 *
 * <p>DB 없이 배선만 본다 — 롤이 실제로 접속 가능해지는지는 {@code TenantPipelineRoleProvisionerTest} 가 살아있는 DB 로 확인한다.
 * 여기서 막으려는 회귀는 "프로비저너 호출 한 줄이 사라지는 것"이고, 그 회귀는 통합 테스트로는 안 잡힌다 — test 프로필은 자동 프로비저닝이 꺼져 있어 호출이 있든 없든
 * 롤이 생기지 않기 때문이다.
 */
@ExtendWith(MockitoExtension.class)
class PlatformTenantServiceRoleProvisioningTest {

  @Mock PlatformTenantRepository tenantRepository;
  @Mock TenantProvisioningService provisioningService;
  @Mock UserRepository userRepository;
  @Mock TenantPipelineRoleProvisioner pipelineRoleProvisioner;
  @Mock PlatformAuditRecorder auditRecorder;
  @Mock TenantDataStoreSetupService dataStoreSetupService;
  @Mock com.smartfirehub.platform.service.TenantVectorStoreSetupService vectorStoreSetupService;
  @Mock TenantScheduleResumer scheduleResumer;
  @Mock SseEmitterRegistry sseEmitterRegistry;

  @InjectMocks PlatformTenantService service;

  private static final CreateTenantRequest REQUEST = new CreateTenantRequest("jeonju", "전주시", 7L);

  private void givenValidRequest() {
    // WD-1324: 잠그지 않은 사전 확인(findById)으로 흔한 잘못된 요청을 먼저 거르고, 외부 저장소 설정 뒤 잠근 재확인
    // (lockActiveFlag)이 최종 판단한다. 외부 생성 실패 시나리오는 잠근 재확인에 닿지 않으므로 lenient 로 둔다.
    when(userRepository.findById(7L)).thenReturn(Optional.of(activeOwner()));
    lenient().when(userRepository.lockActiveFlag(7L)).thenReturn(Optional.of(true));
    when(tenantRepository.slugExists("jeonju")).thenReturn(false);
    when(tenantRepository.insertTenant("jeonju", "전주시")).thenReturn(42L);
    // 저장소 선택이 없는 요청 — 저장소 설정은 아무 일도 하지 않는다(WD-73). 실패 시나리오에서는 setUp 에
    // 닿지 않을 수 있으므로 lenient 로 둔다.
    lenient().when(dataStoreSetupService.setUp(42L, null)).thenReturn(SetupOutcome.none());
  }

  @Test
  void create_provisionsPipelineRole_afterDefaults() {
    givenValidRequest();
    when(tenantRepository.findById(42L))
        .thenReturn(
            Optional.of(
                new TenantSummaryResponse(42L, "jeonju", "전주시", "ACTIVE", 1, LocalDateTime.now())));

    service.create(REQUEST, 1L);

    // 순서가 계약이다 — 롤 생성은 소유자 커넥션이라 이 트랜잭션에 묶이지 않고 독립적으로 커밋된다.
    // 마지막에 두어야 "롤은 커밋됐는데 뒤가 실패해 고아 롤이 남는" 창이 가장 좁다(상세는
    // PlatformTenantService.create 주석).
    InOrder order = inOrder(tenantRepository, provisioningService, pipelineRoleProvisioner);
    order.verify(tenantRepository).insertOwnerMembership(42L, 7L);
    order.verify(provisioningService).provisionDefaults(42L);
    order.verify(pipelineRoleProvisioner).ensureRoleIfAutoProvisionEnabled(42L);

    // WD-12: 감사는 롤 생성(별도 커밋)보다 앞 — 뒤면 감사 실패가 고아 롤 창을 넓힌다.
    InOrder auditOrder = inOrder(provisioningService, auditRecorder, pipelineRoleProvisioner);
    auditOrder.verify(provisioningService).provisionDefaults(42L);
    auditOrder
        .verify(auditRecorder)
        .record(eq(1L), eq("TENANT_CREATE"), eq("tenant"), eq("42"), anyString(), anyMap());
    auditOrder.verify(pipelineRoleProvisioner).ensureRoleIfAutoProvisionEnabled(42L);

    // WD-73: 외부 저장소 설정(행 저장 + 외부 생성)은 시드 뒤·감사 앞·롤 생성 앞 — 보상이 있는 쪽이 먼저 실패해야 고아 롤이
    // 남지 않고, 감사가 실패해도 롤백 보상이 외부 계정을 지운다.
    InOrder storeOrder =
        inOrder(provisioningService, dataStoreSetupService, auditRecorder, pipelineRoleProvisioner);
    storeOrder.verify(provisioningService).provisionDefaults(42L);
    storeOrder.verify(dataStoreSetupService).setUp(42L, null);
    storeOrder
        .verify(auditRecorder)
        .record(eq(1L), eq("TENANT_CREATE"), eq("tenant"), eq("42"), anyString(), anyMap());
    storeOrder.verify(pipelineRoleProvisioner).ensureRoleIfAutoProvisionEnabled(42L);
  }

  /**
   * 외부 계정 생성(DBA_AUTO)이 실패하면(흔한 원인: DBA 비밀번호 오입력) 파이프라인 롤을 만들지 않는다 — 롤은 이 트랜잭션 롤백으로 지워지지 않아, 롤 생성이
   * 앞에 있으면 재시도마다 고아 롤 11개가 쌓인다(WD-73).
   */
  @Test
  void create_externalProvisionFails_neverCreatesPipelineRoles() {
    givenValidRequest();
    when(dataStoreSetupService.setUp(42L, null))
        .thenThrow(new DataStoreProvisioningException("DBA 접속 실패: 연결 실패: ORA-01017"));

    assertThatThrownBy(() -> service.create(REQUEST, 1L))
        .isInstanceOf(DataStoreProvisioningException.class)
        .hasMessageContaining("DBA 접속 실패");

    verify(dataStoreSetupService).setUp(42L, null);
    verify(pipelineRoleProvisioner, never()).ensureRoleIfAutoProvisionEnabled(anyLong());
    verify(auditRecorder, never())
        .record(anyLong(), anyString(), anyString(), anyString(), anyString(), anyMap());
    verify(tenantRepository, never()).findById(anyLong());
  }

  /**
   * 롤 생성이 실패하면 예외가 그대로 전파돼야 한다 — 삼키면 "행은 있고 롤은 없는" 테넌트 2와 똑같은 상태가 트랜잭션 커밋과 함께 확정된다. 전파되면 프로비저너 자신의
   * 트랜잭션도, 이 {@code @Transactional} 의 tenant·membership 삽입도 모두 롤백되므로 아무것도 남지 않고 같은 slug 로 재시도할 수
   * 있다.
   */
  @Test
  void create_propagatesRoleProvisioningFailure() {
    givenValidRequest();
    Mockito.doThrow(new IllegalStateException("CREATE ROLE 실패"))
        .when(pipelineRoleProvisioner)
        .ensureRoleIfAutoProvisionEnabled(42L);

    assertThatThrownBy(() -> service.create(REQUEST, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("CREATE ROLE 실패");
  }

  /** 입력 검증에서 막히면 DB 롤을 만들지 않는다 — 고아 롤을 남길 이유가 없다. */
  @Test
  void create_withUnknownOwner_doesNotTouchRoleProvisioner() {
    when(userRepository.findById(anyLong())).thenReturn(Optional.empty());

    assertThatThrownBy(() -> service.create(REQUEST, 1L))
        .isInstanceOf(IllegalArgumentException.class);

    verifyNoInteractions(pipelineRoleProvisioner);
    verify(tenantRepository, Mockito.never())
        .insertTenant(ArgumentMatchers.anyString(), ArgumentMatchers.anyString());
  }

  /**
   * 잠그지 않은 사전 확인은 통과했지만 외부 저장소 설정 사이 정지가 커밋돼, 잠근 재확인이 비활성을 읽으면 거절한다(WD-1324 리뷰 후속).
   * 감사·파이프라인 롤 생성(별도 커밋) 전에 막혀 고아 롤이 남지 않고, 외부 계정은 롤백 보상이 지운다.
   */
  @Test
  void create_ownerDeactivatedDuringSetUp_rejectsBeforeAuditAndRoles() {
    givenValidRequest();
    when(userRepository.lockActiveFlag(7L)).thenReturn(Optional.of(false));

    assertThatThrownBy(() -> service.create(REQUEST, 1L))
        .isInstanceOfSatisfying(
            FieldValidationException.class,
            e -> {
              assertThat(e.getField()).isEqualTo("ownerUserId");
              assertThat(e.getMessage()).contains("비활성화된 계정은 초기 Owner 로 지정할 수 없습니다").contains("owner7");
            });

    // 잠근 재확인은 외부 저장소 설정 뒤에 온다 — 고객 DB 호출 동안 Owner 행을 잠그지 않는다.
    var order = inOrder(dataStoreSetupService, userRepository);
    order.verify(dataStoreSetupService).setUp(42L, null);
    order.verify(userRepository).lockActiveFlag(7L);
    verifyNoInteractions(pipelineRoleProvisioner, auditRecorder);
  }

  private static UserResponse activeOwner() {
    return new UserResponse(7L, "owner7", "owner7@example.com", "소유자", true, LocalDateTime.now());
  }

  private static TenantSummaryResponse tenantIn(String status) {
    return new TenantSummaryResponse(42L, "jeonju", "전주시", status, 1, LocalDateTime.now());
  }

  /**
   * 정지→재개 시 파이프라인 롤(실행 롤 + PYTHON 읽기 슬롯 롤)을 보장한다(WD-29) — V137·기동 치유는 ACTIVE 테넌트만 돌아 정지 중이던 테넌트는 슬롯
   * 롤 없이 재개된다. 감사 뒤 마지막에 부른다. 호출을 지우면 이 테스트가 실패한다(변이).
   */
  @Test
  void activate_fromSuspended_ensuresPipelineRoles_afterAudit() {
    when(tenantRepository.findById(42L)).thenReturn(Optional.of(tenantIn("SUSPENDED")));
    // 조건부 갱신(WD-322) — 실제로 상태가 바뀐 경우를 흉내 낸다(무변화면 0).
    when(tenantRepository.updateStatus(eq(42L), anyString())).thenReturn(1);

    service.activate(42L, 1L);

    InOrder order =
        inOrder(tenantRepository, auditRecorder, pipelineRoleProvisioner, scheduleResumer);
    order.verify(tenantRepository).updateStatus(42L, "ACTIVE");
    order
        .verify(auditRecorder)
        .record(eq(1L), eq("TENANT_ACTIVATE"), eq("tenant"), eq("42"), anyString(), anyMap());
    order.verify(pipelineRoleProvisioner).ensureRoleIfAutoProvisionEnabled(42L);
    // 예약 재등록(WD-174)은 커밋 뒤로 미뤄 건다 — 롤 보장이 실패해 롤백되면 걸리지 않게 마지막에 둔다
    order.verify(scheduleResumer).resumeAfterCommit(42L);
  }

  /** 롤 보장 실패는 전파한다 — 삼키면 "ACTIVE 인데 롤 없음"이 커밋된다. 전파하면 @Transactional 이 상태 변경을 롤백한다. */
  @Test
  void activate_propagatesRoleProvisioningFailure() {
    when(tenantRepository.findById(42L)).thenReturn(Optional.of(tenantIn("SUSPENDED")));
    // 조건부 갱신(WD-322) — 실제로 상태가 바뀐 경우를 흉내 낸다(무변화면 0).
    when(tenantRepository.updateStatus(eq(42L), anyString())).thenReturn(1);
    Mockito.doThrow(new IllegalStateException("CREATE ROLE 실패"))
        .when(pipelineRoleProvisioner)
        .ensureRoleIfAutoProvisionEnabled(42L);

    assertThatThrownBy(() -> service.activate(42L, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("CREATE ROLE 실패");
  }

  /** 이미 ACTIVE 면 무변화 — 롤도 건드리지 않는다. 정지는 롤을 만들 이유가 없다. */
  @Test
  void activate_whenAlreadyActive_andSuspend_doNotTouchRoleProvisioner() {
    when(tenantRepository.findById(42L)).thenReturn(Optional.of(tenantIn("ACTIVE")));
    // 조건부 갱신(WD-322) — 실제로 상태가 바뀐 경우를 흉내 낸다(무변화면 0).
    when(tenantRepository.updateStatus(eq(42L), anyString())).thenReturn(1);
    service.activate(42L, 1L);
    service.suspend(42L, 1L);

    verify(tenantRepository).updateStatus(42L, "SUSPENDED");
    verifyNoInteractions(pipelineRoleProvisioner);
    // 무변화 재개와 정지는 예약을 다시 걸지 않는다(WD-174) — 정지 중 발화는 발화 시점 관문이 막는다
    verifyNoInteractions(scheduleResumer);
  }

  /**
   * WD-190: 정지는 그 워크스페이스 알림 연결을 모두 닫고(트랜잭션 밖 단위 테스트라 즉시 실행), 재활성은 닫지 않는다. 롤백 시 닫지 않는지는
   * PlatformTenantControllerTest 가 실제 트랜잭션으로 본다.
   */
  @Test
  void suspend_closesTenantStreams_activateDoesNot() {
    when(tenantRepository.findById(42L)).thenReturn(Optional.of(tenantIn("SUSPENDED")));
    // 조건부 갱신(WD-322) — 실제로 상태가 바뀐 경우를 흉내 낸다(무변화면 0).
    when(tenantRepository.updateStatus(eq(42L), anyString())).thenReturn(1);
    service.activate(42L, 1L);
    verifyNoInteractions(sseEmitterRegistry);

    when(tenantRepository.findById(42L)).thenReturn(Optional.of(tenantIn("ACTIVE")));
    service.suspend(42L, 1L);
    verify(sseEmitterRegistry).closeTenant(42L);
  }
}
