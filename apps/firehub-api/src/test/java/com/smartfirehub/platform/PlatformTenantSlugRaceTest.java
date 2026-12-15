package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

import com.smartfirehub.global.exception.FieldValidationException;
import com.smartfirehub.global.tenant.TenantPipelineRoleProvisioner;
import com.smartfirehub.global.tenant.TenantProvisioningService;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.platform.repository.PlatformTenantRepository;
import com.smartfirehub.platform.service.PlatformAuditRecorder;
import com.smartfirehub.platform.service.PlatformTenantService;
import com.smartfirehub.platform.service.TenantDataStoreSetupService;
import com.smartfirehub.platform.service.TenantDataStoreSetupService.SetupOutcome;
import com.smartfirehub.platform.service.TenantScheduleResumer;
import com.smartfirehub.platform.service.TenantVectorStoreSetupService;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.time.LocalDateTime;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;

/**
 * 테넌트 slug 중복이 <b>경합(사전 검사와 INSERT 사이)</b> 으로만 발생할 때도 400 필드 오류로 나온다 고정한다(WD-1566).
 *
 * <p>사전 검사({@code slugExists})와 {@code insertTenant} 사이에 같은 slug 가 다른 요청으로 먼저 커밋되면 INSERT 가 DB 유일
 * 제약에 걸려, 이대로 두면 409 "이미 같은 값이 있어 저장할 수 없습니다"({@code errors: null})로 새고 관리자 콘솔이 식별자 칸에
 * 오류를 붙이지 못한다. 순차 중복은 이미 400 {@code VALIDATION_FAILED} + {@code errors.slug} 로 오므로, 경합 경로도 같은
 * 필드 오류로 번역돼야 응답이 갈리지 않는다.
 *
 * <p>DB 없이 배선만 본다 — 실제 DB 유일 제약 위반이 {@code DuplicateKeyException} 으로 올라오는지는 통합 테스트가 확인한다.
 */
@ExtendWith(MockitoExtension.class)
class PlatformTenantSlugRaceTest {

  @Mock PlatformTenantRepository tenantRepository;
  @Mock TenantProvisioningService provisioningService;
  @Mock UserRepository userRepository;
  @Mock TenantPipelineRoleProvisioner pipelineRoleProvisioner;
  @Mock PlatformAuditRecorder auditRecorder;
  @Mock TenantDataStoreSetupService dataStoreSetupService;
  @Mock TenantVectorStoreSetupService vectorStoreSetupService;
  @Mock TenantScheduleResumer scheduleResumer;
  @Mock SseEmitterRegistry sseEmitterRegistry;

  @InjectMocks PlatformTenantService service;

  private static final CreateTenantRequest REQUEST = new CreateTenantRequest("jeonju", "전주시", 7L);

  /** 공통 배선 — PlatformTenantServiceRoleProvisioningTest 와 같고, INSERT 까지는 성공으로 둔다(실패는 각 테스트가 지정). */
  private void givenValidRequest() {
    // WD-1324 와 동일: 잠그지 않은 사전 확인은 통과했지만(활성 Owner), 저장 시점에는 이미 같은 slug 가 커밋된 상태
    when(userRepository.findById(7L)).thenReturn(Optional.of(activeOwner()));
    lenient().when(userRepository.lockActiveFlag(7L)).thenReturn(Optional.of(true));
    // 사전 검사는 낡았다(같은 slug 가 다른 요청으로 방금 커밋됨) — INSERT 가 최종 판정한다
    when(tenantRepository.slugExists("jeonju")).thenReturn(false);
    // 저장소 선택이 없는 요청 — 저장소 설정은 아무 일도 하지 않는다(WD-73). INSERT 실패로 setUp 에 닿지 않으므로 lenient.
    lenient().when(dataStoreSetupService.setUp(42L, null)).thenReturn(SetupOutcome.none());
  }

  /** 경합 시나리오 배선 — 공통 배선 위에 INSERT 만 유일 제약 위반으로 실패한다. */
  private void givenRaceRequest() {
    givenValidRequest();
    when(tenantRepository.insertTenant("jeonju", "전주시"))
        .thenThrow(
            new DuplicateKeyException(
                "duplicate key value violates unique constraint \"tenant_slug_key\""));
  }

  @Test
  void create_slugDuplicateRace_translatesToFieldValidationOnSlug() {
    givenRaceRequest();

    // INSERT 유일 제약 위반은 사전 검사와 같은 400 필드 오류로 번역되어야 한다 — 409 일반 문구(errors: null)로 새면
    // 관리자 콘솔이 식별자 칸에 오류를 붙일 수 없다(WD-1566).
    assertThatThrownBy(() -> service.create(REQUEST, 1L))
        .isInstanceOfSatisfying(
            FieldValidationException.class, e -> assertThat(e.getField()).isEqualTo("slug"))
        .hasMessageContaining("이미 사용 중인 식별자입니다: jeonju");
  }

  @Test
  void create_nonDuplicateIntegrityViolation_propagatesAsIs() {
    // 공통 배선만 두고 INSERT 는 slug 가 아닌 무결성 위반(FK·체크·NOT NULL 등)으로 실패하는 상황을 만든다
    givenValidRequest();
    when(tenantRepository.insertTenant("jeonju", "전주시"))
        .thenThrow(new DataIntegrityViolationException("FK/체크 위반 상황"));

    // 비중복 무결성 위반은 원인 가려짐을 위해 그대로 전파한다 — slug 충돌로 번역되면 "이미 사용 중인 식별자" 라는
    // 뒤섞인 문구로 진단이 불가능하다. 이 테스트가 스펙의 "FK·체크·NOT NULL 은 400 필드 오류로 바뀌지 말 것"을
    // 못 박는다 — catch 를 DataIntegrityViolationException 까지 넓히면 여기서 실패한다.
    assertThatThrownBy(() -> service.create(REQUEST, 1L))
        .isInstanceOf(DataIntegrityViolationException.class)
        .isNotInstanceOf(FieldValidationException.class);
  }

  private static UserResponse activeOwner() {
    return new UserResponse(7L, "owner7", "owner7@example.com", "소유자", true, LocalDateTime.now());
  }
}
