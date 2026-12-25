package com.smartfirehub.global.security;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.user.repository.UserRepository;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.Set;
import java.util.stream.Collectors;
import org.jspecify.annotations.NonNull;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;

@Component
public class PermissionInterceptor implements HandlerInterceptor {

  /**
   * 운영자가 전역 계정을 비활성화한 사용자의 요청 — 권한 필요 요청에는 권한 요청 대신 계정 상태를 알리고(WD-315), 권한 표시가 없는 쓰기 요청도 이 코드로
   * 막는다(WD-2000).
   */
  public static final String ACCOUNT_DEACTIVATED = "ACCOUNT_DEACTIVATED";

  /**
   * 테넌트를 고르지 않은 토큰의 권한 필요 요청 — 권한 요청 대신 워크스페이스 선택을 안내한다(WD-1412). {@code @RequirePermission} 거절 경로만
   * 해당하며, UserController·DatasetAccessGuard 가 직접 만드는 403 은 범위 밖이다.
   */
  public static final String TENANT_NOT_SELECTED = "TENANT_NOT_SELECTED";

  /** 필터가 tenant 클레임 없는 사용자 평면 토큰에 세우는 요청 속성. 권한 부족 거절 때 원인을 구분하는 데 쓴다(WD-1412). */
  public static final String TENANT_NOT_SELECTED_ATTR = "firehub.tenantNotSelected";

  /** 워크스페이스 관리자가 멤버십을 정지한 사용자의 권한 필요 요청(WD-315). */
  public static final String MEMBERSHIP_SUSPENDED = "MEMBERSHIP_SUSPENDED";

  /** 상태를 바꾸지 않는 메서드 — 이 밖의 메서드는 쓰기로 본다(WD-2000). */
  private static final Set<String> READ_METHODS = Set.of("GET", "HEAD", "OPTIONS");

  /*
   * 거부 사유 조회·비활성 계정 쓰기 차단용 저장소. ObjectProvider 인 이유: @WebMvcTest 슬라이스(45개 클래스)는 이 인터셉터를 올리지만 저장소 빈은 없다 —
   * 직접 주입하면 그 컨텍스트가 모두 깨진다. 빈이 없으면 사유 조회를 건너뛰고 지금처럼 권한 요청 안내를 내며, 쓰기 차단도 하지 않는다.
   */
  private final ObjectProvider<UserRepository> userRepository;
  private final ObjectProvider<MembershipRepository> membershipRepository;

  public PermissionInterceptor(
      ObjectProvider<UserRepository> userRepository,
      ObjectProvider<MembershipRepository> membershipRepository) {
    this.userRepository = userRepository;
    this.membershipRepository = membershipRepository;
  }

  /**
   * 권한 부족 403 의 사용자용 문구. 웹은 서버 message 를 그대로 토스트로 보여 주므로 영어 원문("Missing required permission: …")이
   * 화면에 뜨던 것을 한국어 안내로 바꾼다(WD-127). 필요 권한 코드는 관리자가 어떤 권한을 줘야 하는지 알 수 있게 괄호로 남긴다. 인터셉터 밖에서 같은 403 을
   * 던지는 곳(UserController·DatasetAccessGuard)도 이 문구를 쓴다.
   */
  public static String missingPermissionMessage(String permission) {
    return "이 작업을 할 권한이 없습니다. 관리자에게 권한을 요청하세요. (필요 권한: " + permission + ")";
  }

  /**
   * 비활성 계정 거절 403. 인터셉터가 읽기로 보는 GET 이 실제로는 쓰기인 곳(OAuth state 발급)도 같은 코드·문구로 거절하게 한 곳에 둔다(WD-2000).
   */
  public static CodedApiException accountDeactivated() {
    return new CodedApiException(
        HttpStatus.FORBIDDEN, ACCOUNT_DEACTIVATED, "계정이 비활성화되어 이 작업을 할 수 없습니다. 운영자에게 문의하세요.");
  }

  /** 워크스페이스를 고르지 않은 토큰의 거절 403. 권한 표시 없이 소속을 직접 보는 곳(채널 연결)도 같은 코드·문구를 쓴다(WD-2015). */
  public static CodedApiException tenantNotSelected() {
    return new CodedApiException(
        HttpStatus.FORBIDDEN,
        TENANT_NOT_SELECTED,
        "워크스페이스를 선택해야 이 작업을 할 수 있습니다. 워크스페이스를 고른 뒤 다시 시도하세요. (API: POST /api/v1/auth/select-tenant)");
  }

  @Override
  public boolean preHandle(
      @NonNull HttpServletRequest request,
      @NonNull HttpServletResponse response,
      @NonNull Object handler) {
    // Skip permission check on async dispatch (e.g., SseEmitter completion)
    if (request.getDispatcherType() == jakarta.servlet.DispatcherType.ASYNC) {
      return true;
    }

    if (!(handler instanceof HandlerMethod handlerMethod)) {
      return true;
    }

    RequirePermission methodAnnotation = handlerMethod.getMethodAnnotation(RequirePermission.class);
    RequirePermission classAnnotation =
        handlerMethod.getBeanType().getAnnotation(RequirePermission.class);

    RequirePermission annotation = methodAnnotation != null ? methodAnnotation : classAnnotation;
    if (annotation == null) {
      // 권한 표시가 없는 API 는 권한 0 이어도 통과하므로, 비활성 계정의 쓰기는 여기서 따로 막는다(WD-2000).
      rejectDeactivatedWrite(request, handlerMethod);
      return true;
    }

    Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
    if (authentication == null || !authentication.isAuthenticated()) {
      throw new AccessDeniedException("Authentication required");
    }

    Set<String> userPermissions =
        authentication.getAuthorities().stream()
            .map(GrantedAuthority::getAuthority)
            .collect(Collectors.toSet());

    for (String requiredPermission : annotation.value()) {
      if (!userPermissions.contains(requiredPermission)) {
        rejectWithSpecificCause(request, authentication);
        throw new AccessDeniedException(missingPermissionMessage(requiredPermission));
      }
    }

    return true;
  }

  /**
   * 비활성 계정이 살아 있는 access token 으로 권한 표시 없는 쓰기 API(본인 정보·비밀번호·채널 설정 등)를 부르면 거절한다(WD-2000). 핸들러마다
   * 확인하지 않고 여기서 보는 이유는 앞으로 생길 API 도 같은 규칙을 받게 하려는 것이다. 예외는 {@link AllowedForDeactivatedAccount}.
   *
   * <p>요청에 권한이 하나라도 실려 있으면 DB 를 다시 보지 않는다 — 필터가 요청마다 캐시 없이 읽고, 그 조회가 활성 계정·ACTIVE 멤버십만 조인하므로 활성 계정이
   * 확실하다. 운영자 평면·익명 요청은 대상이 아니다. 공개 경로(트리거·웹훅)도 비활성 계정의 토큰이 실려 있으면 막는다.
   */
  private void rejectDeactivatedWrite(HttpServletRequest request, HandlerMethod handlerMethod) {
    if (READ_METHODS.contains(request.getMethod())
        || handlerMethod.hasMethodAnnotation(AllowedForDeactivatedAccount.class)) {
      return;
    }
    Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
    if (authentication == null
        || authentication instanceof PlatformAuthentication
        || !(authentication.getPrincipal() instanceof Long userId)
        || !authentication.getAuthorities().isEmpty()) {
      return;
    }
    UserRepository users = userRepository.getIfAvailable();
    if (users != null) {
      rejectIfDeactivated(users, userId);
    }
  }

  /** 계정이 비활성화돼 있으면 그 사유의 403 을 던진다. */
  private void rejectIfDeactivated(UserRepository users, Long userId) {
    if (users.isDeactivated(userId)) {
      throw accountDeactivated();
    }
  }

  /**
   * 권한이 비어 거부된 까닭이 계정 비활성·멤버십 정지·테넌트 미선택이면 그 사유로 403 을 던진다(WD-315, WD-1412). 판정 순서는 계정 비활성 → 멤버십
   * 정지(테넌트가 선 경우) → 테넌트 미선택이다.
   *
   * <p>필터가 싣는 권한은 ACTIVE 멤버십·활성 계정에서만 나오므로({@code
   * PermissionRepository#findPermissionCodesByUserId}), 열린 화면에서 비활성화·정지된 사용자는 소유자여도 권한이 0 이 되어
   * 「관리자에게 권한을 요청하세요」를 받았다 — 요청할 대상이 없거나 역할 문제로 오해한다. 거부 경로에서만 조회하므로 정상 요청에는 비용이 없다. 운영자 평면은 멤버십·계정
   * 활성과 무관한 권한이라 보지 않는다.
   *
   * <p>테넌트 미선택(WD-1412)은 권한이 0 이라 「권한을 요청하세요」로 거부돼 원인을 알 수 없던 경우다. 필터가 세운 요청 속성이 있고 고를 수 있는 워크스페이스가
   * 남아 있을 때만(로그인 memberships 와 같은 findActiveByUser) select-tenant 를 안내한다 — 멤버십 0개·전부 정지면 안내해도 소용없어
   * 기존 문구를 유지한다.
   *
   * <p>멤버십 사유는 TenantContext 가 선 요청(웹 세션)에서만 낸다. 내부 위임 요청(AI 등)은 정지된 멤버십이면 필터가 테넌트를 세우지 않으므로 계정
   * 비활성만 가리고, 나머지는 지금처럼 권한 안내로 거부된다(fail-closed 는 같다). 워크스페이스 정지는 권한을 0 으로 만들지 않아 여기로 오지 않는다.
   */
  private void rejectWithSpecificCause(HttpServletRequest request, Authentication authentication) {
    if (authentication instanceof PlatformAuthentication
        || !(authentication.getPrincipal() instanceof Long userId)) {
      return;
    }
    UserRepository users = userRepository.getIfAvailable();
    MembershipRepository memberships = membershipRepository.getIfAvailable();
    if (users == null || memberships == null) {
      return;
    }
    rejectIfDeactivated(users, userId);
    Long tenantId = TenantContext.get();
    if (tenantId != null
        && memberships.findInTenant(userId, tenantId).map(m -> !m.isActive()).orElse(false)) {
      throw new CodedApiException(
          HttpStatus.FORBIDDEN,
          MEMBERSHIP_SUSPENDED,
          "이 워크스페이스의 멤버십이 정지되어 이 작업을 할 수 없습니다. 워크스페이스 관리자에게 문의하세요.");
    }
    if (Boolean.TRUE.equals(request.getAttribute(TENANT_NOT_SELECTED_ATTR))
        && !memberships.findActiveByUser(userId).isEmpty()) {
      throw tenantNotSelected();
    }
  }
}
