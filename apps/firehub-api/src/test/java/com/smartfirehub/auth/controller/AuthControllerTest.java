package com.smartfirehub.auth.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.smartfirehub.auth.dto.LoginRequest;
import com.smartfirehub.auth.dto.SignupRequest;
import com.smartfirehub.auth.dto.TokenResponse;
import com.smartfirehub.auth.exception.AccountLockedException;
import com.smartfirehub.auth.service.AuthService;
import com.smartfirehub.auth.service.LoginIpGate;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import com.smartfirehub.tenant.dto.UnavailableWorkspace;
import com.smartfirehub.user.dto.UserResponse;
import jakarta.servlet.http.Cookie;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

@SuppressWarnings("null")
class AuthControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;

  @Autowired private ObjectMapper objectMapper;

  @Autowired private AuthService authService;

  @Autowired private JwtTokenProvider jwtTokenProvider;

  @Autowired private JwtProperties jwtProperties;

  @Autowired private PermissionService permissionService;

  /** IP 키 게이트(WD-630) — 슬라이스에서는 줄 세우기 없이 로그인 호출을 그대로 통과시킨다(게이트 동작은 LoginIpGateTest 가 본다). */
  @Autowired private LoginIpGate loginIpGate;

  @BeforeEach
  void passThroughLoginIpGate() {
    when(loginIpGate.run(any(Supplier.class)))
        .thenAnswer(invocation -> invocation.<Supplier<?>>getArgument(0).get());
  }

  /** 공개 엔드포인트 — 인증 없이 열림 여부를 돌려준다(로그인 화면이 가입 링크를 숨길지 정한다). */
  @Test
  void signupStatus_isPublic() throws Exception {
    when(authService.isSignupOpen()).thenReturn(false);

    mockMvc
        .perform(get("/api/v1/auth/signup-status"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.open").value(false));
  }

  /** 가입이 닫혔을 때 403 + 기계 판독용 code 가 응답 본문에 실린다. */
  @Test
  void signup_closed_returnsForbiddenWithCode() throws Exception {
    when(authService.signup(any()))
        .thenThrow(
            new CodedApiException(
                HttpStatus.FORBIDDEN, "SIGNUP_DISABLED", "계정은 워크스페이스 관리자가 추가합니다"));

    mockMvc
        .perform(
            post("/api/v1/auth/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"username\":\"a@b.io\",\"password\":\"Password123\",\"name\":\"A\"}"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("SIGNUP_DISABLED"));
  }

  @Test
  void signup_returnsCreated() throws Exception {
    SignupRequest request =
        new SignupRequest("test@example.com", "test@example.com", "Password123", "Test User");
    UserResponse response =
        new UserResponse(
            1L, "test@example.com", "test@example.com", "Test User", true, LocalDateTime.now());

    when(authService.signup(any(SignupRequest.class))).thenReturn(response);

    mockMvc
        .perform(
            post("/api/v1/auth/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.username").value("test@example.com"))
        .andExpect(jsonPath("$.name").value("Test User"));
  }

  /** WD-125: 가입 이름 상한도 DB 컬럼과 같은 50자 — 51자는 검증 400 으로 막고 가입을 시도하지 않는다. */
  @Test
  void signup_nameOver50_returnsBadRequestWithoutSignup() throws Exception {
    SignupRequest request =
        new SignupRequest("test@example.com", "test@example.com", "Password123", "가".repeat(51));

    mockMvc
        .perform(
            post("/api/v1/auth/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름은 50자 이하여야 합니다"));

    verify(authService, never()).signup(any());
  }

  /**
   * WD-605: 비밀번호가 UTF-8 72바이트를 넘으면 400 + 한국어 필드 문구, 가입 시도 없음. BCrypt 가 앞 72바이트만 쓰므로 그 뒤는 비밀번호 구실을 못
   * 한다. "Aa1" + 한글 24자 = 27자·75바이트 — 글자 수 상한(예전 128자)으로는 통과하던 값이다.
   */
  @Test
  void signup_passwordOver72Bytes_returnsKoreanFieldErrorWithoutSignup() throws Exception {
    SignupRequest request =
        new SignupRequest(
            "test@example.com", "test@example.com", "Aa1" + "가".repeat(24), "Test User");

    mockMvc
        .perform(
            post("/api/v1/auth/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.password").value("비밀번호는 72바이트(영문·숫자 72자, 한글 24자) 이하여야 합니다"));

    verify(authService, never()).signup(any());
  }

  /** WD-2073: 보이는 글자가 없는 이름(폭 없는 공백)은 이름 칸 오류 400 이고 가입을 시도하지 않는다. */
  @Test
  void signup_invisibleName_returnsBadRequestWithoutSignup() throws Exception {
    SignupRequest request =
        new SignupRequest("test@example.com", "test@example.com", "Password123", "\u200b");

    mockMvc
        .perform(
            post("/api/v1/auth/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 입력하세요"));

    verify(authService, never()).signup(any());
  }

  @Test
  void signup_invalidEmail_returnsBadRequest() throws Exception {
    SignupRequest request = new SignupRequest("not-email", "not-email", "Password123", "Test User");

    mockMvc
        .perform(
            post("/api/v1/auth/signup")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void login_returnsOkWithCookie() throws Exception {
    LoginRequest request = new LoginRequest("test@example.com", "Password123");
    TokenResponse tokenResponse =
        new TokenResponse("access-token", "refresh-token", "Bearer", 1800);

    when(authService.login(any(LoginRequest.class))).thenReturn(tokenResponse);
    when(jwtProperties.refreshExpiration()).thenReturn(604800000L);

    mockMvc
        .perform(
            post("/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accessToken").value("access-token"))
        .andExpect(jsonPath("$.refreshToken").doesNotExist())
        .andExpect(jsonPath("$.tokenType").value("Bearer"))
        .andExpect(header().exists("Set-Cookie"));
  }

  /**
   * WD-281: 정지된 워크스페이스 목록이 응답 본문까지 사유와 함께 직렬화된다. withoutRefreshToken() 이 새 필드를 조용히 떨어뜨리지 않는지도 함께
   * 지킨다.
   */
  @Test
  void login_serializesUnavailableWorkspaces() throws Exception {
    LoginRequest request = new LoginRequest("test@example.com", "Password123");
    TokenResponse tokenResponse =
        new TokenResponse(
            "access-token",
            "refresh-token",
            "Bearer",
            1800,
            null,
            List.of(),
            false,
            List.of(
                new UnavailableWorkspace("정지된 팀", UnavailableWorkspace.Reason.MEMBERSHIP_SUSPENDED),
                new UnavailableWorkspace(
                    "닫힌 회사", UnavailableWorkspace.Reason.WORKSPACE_SUSPENDED)));

    when(authService.login(any(LoginRequest.class))).thenReturn(tokenResponse);
    when(jwtProperties.refreshExpiration()).thenReturn(604800000L);

    mockMvc
        .perform(
            post("/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.memberships.length()").value(0))
        .andExpect(jsonPath("$.unavailableWorkspaces.length()").value(2))
        .andExpect(jsonPath("$.unavailableWorkspaces[0].tenantName").value("정지된 팀"))
        .andExpect(jsonPath("$.unavailableWorkspaces[0].reason").value("MEMBERSHIP_SUSPENDED"))
        .andExpect(jsonPath("$.unavailableWorkspaces[0].tenantId").doesNotExist())
        .andExpect(jsonPath("$.unavailableWorkspaces[1].tenantName").value("닫힌 회사"))
        .andExpect(jsonPath("$.unavailableWorkspaces[1].reason").value("WORKSPACE_SUSPENDED"));
  }

  @Test
  void refresh_withCookie_returnsOk() throws Exception {
    TokenResponse tokenResponse = new TokenResponse("new-access", "new-refresh", "Bearer", 1800);

    when(authService.refresh(eq("some-refresh-token"), isNull())).thenReturn(tokenResponse);
    when(jwtProperties.refreshExpiration()).thenReturn(604800000L);

    mockMvc
        .perform(
            post("/api/v1/auth/refresh").cookie(new Cookie("refreshToken", "some-refresh-token")))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accessToken").value("new-access"))
        .andExpect(header().exists("Set-Cookie"));
  }

  /** 재전송 키 헤더(WD-2055)는 가공 없이 서비스로 넘어간다. */
  @Test
  void refresh_withReplayKeyHeader_passesItToService() throws Exception {
    String replayKey = "k".repeat(64);
    when(authService.refresh("some-refresh-token", replayKey))
        .thenReturn(new TokenResponse("new-access", "new-refresh", "Bearer", 1800));
    when(jwtProperties.refreshExpiration()).thenReturn(604800000L);

    mockMvc
        .perform(
            post("/api/v1/auth/refresh")
                .header("X-Refresh-Replay-Key", replayKey)
                .cookie(new Cookie("refreshToken", "some-refresh-token")))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.accessToken").value("new-access"));

    verify(authService).refresh("some-refresh-token", replayKey);
  }

  @Test
  void refresh_withoutCookie_returnsUnauthorized() throws Exception {
    mockMvc.perform(post("/api/v1/auth/refresh")).andExpect(status().isUnauthorized());
  }

  @Test
  void login_accountLocked_returns429() throws Exception {
    LoginRequest request = new LoginRequest("locked@example.com", "Password123");

    when(authService.login(any(LoginRequest.class)))
        .thenThrow(
            new AccountLockedException("Too many failed login attempts. Please try again later."));

    mockMvc
        .perform(
            post("/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isTooManyRequests())
        .andExpect(jsonPath("$.status").value(429))
        .andExpect(jsonPath("$.error").value("Too Many Requests"));
  }

  @Test
  void logout_returnsNoContent() throws Exception {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));

    mockMvc
        .perform(post("/api/v1/auth/logout").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNoContent())
        .andExpect(header().exists("Set-Cookie"));

    verify(authService).logout(1L);
  }

  /**
   * /me/permissions 는 세션 사용자의 권한 코드 목록을 반환한다. ai-agent 가 MCP 파괴 도구 필터링에 사용하는 경로이므로 JWT/Internal 인증
   * 어느 쪽에서도 동작해야 한다. 여기서는 JWT 경로를 검증한다.
   */
  @Test
  void getMyPermissions_returnsCodes() throws Exception {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(42L, null, false)));
    when(permissionService.getUserPermissions(42L))
        .thenReturn(Set.of("dataset:read", "dataset:delete"));

    mockMvc
        .perform(get("/api/v1/auth/me/permissions").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$").isArray())
        .andExpect(jsonPath("$.length()").value(2));
  }

  /** 이 브라우저 세션 로그아웃(WD-1176) — 액세스 토큰 없이 리프레시 쿠키만으로 패밀리를 끝내고 쿠키를 지운다. */
  @Test
  void logoutSession_withCookie_revokesFamilyAndClearsCookie() throws Exception {
    when(authService.logoutSession("raw-1", null)).thenReturn(true);

    mockMvc
        .perform(post("/api/v1/auth/logout/session").cookie(new Cookie("refreshToken", "raw-1")))
        .andExpect(status().isNoContent())
        .andExpect(
            header().string("Set-Cookie", org.hamcrest.Matchers.containsString("refreshToken=")))
        .andExpect(
            header().string("Set-Cookie", org.hamcrest.Matchers.containsString("Max-Age=0")));

    verify(authService).logoutSession("raw-1", null);
  }

  /** 쿠키가 없어도 204 — 이미 끝난 세션이거나 쿠키가 만료된 경우에도 화면이 같은 흐름을 탄다. */
  @Test
  void logoutSession_withoutCookie_returnsNoContent() throws Exception {
    when(authService.logoutSession(null, null)).thenReturn(true);

    mockMvc
        .perform(post("/api/v1/auth/logout/session"))
        .andExpect(status().isNoContent())
        .andExpect(
            header().string("Set-Cookie", org.hamcrest.Matchers.containsString("Max-Age=0")));

    verify(authService).logoutSession(null, null);
  }

  /** 만료·깨진 Bearer 가 붙어 와도 막히지 않는다 — 이 엔드포인트는 쿠키만 본다. */
  @Test
  void logoutSession_withInvalidBearer_stillNoContent() throws Exception {
    when(jwtTokenProvider.parseAccessToken("not-a-jwt")).thenReturn(Optional.empty());

    mockMvc
        .perform(
            post("/api/v1/auth/logout/session")
                .header("Authorization", "Bearer not-a-jwt")
                .cookie(new Cookie("refreshToken", "raw-1")))
        .andExpect(status().isNoContent());

    verify(authService).logoutSession("raw-1", null);
  }

  /** 본문의 expectedUserId 가 서비스로 그대로 전달된다. */
  @Test
  void logoutSession_passesExpectedUserIdToService() throws Exception {
    when(authService.logoutSession("raw-1", 7L)).thenReturn(true);

    mockMvc
        .perform(
            post("/api/v1/auth/logout/session")
                .contentType("application/json")
                .content("{\"expectedUserId\":7}")
                .cookie(new Cookie("refreshToken", "raw-1")))
        .andExpect(status().isNoContent())
        .andExpect(
            header().string("Set-Cookie", org.hamcrest.Matchers.containsString("Max-Age=0")));

    verify(authService).logoutSession("raw-1", 7L);
  }

  /** 서비스가 false(다른 사용자의 쿠키) 면 쿠키 삭제 헤더 없이 204 — 같은 브라우저의 다른 사용자를 로그아웃시키지 않는다. */
  @Test
  void logoutSession_serviceFalse_doesNotClearCookie() throws Exception {
    when(authService.logoutSession("raw-1", 7L)).thenReturn(false);

    mockMvc
        .perform(
            post("/api/v1/auth/logout/session")
                .contentType("application/json")
                .content("{\"expectedUserId\":7}")
                .cookie(new Cookie("refreshToken", "raw-1")))
        .andExpect(status().isNoContent())
        .andExpect(header().doesNotExist("Set-Cookie"));
  }
}
