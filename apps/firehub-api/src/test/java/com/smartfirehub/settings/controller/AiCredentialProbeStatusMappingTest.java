package com.smartfirehub.settings.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.platform.repository.PlatformRoleRepository;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.ai.HostingChangeAuditor;
import com.smartfirehub.securitylevel.ai.HostingDeclarationPolicy;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.OpencodeProbeService;
import com.smartfirehub.settings.service.OpencodeProbeService.ProbeResult;
import com.smartfirehub.settings.service.OpencodeProbeService.ProbeResult.Reason;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.support.WebMvcSliceTestBase;
import com.smartfirehub.tenant.repository.MembershipRepository;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/**
 * {@code OpencodeProbeService} 를 mock 해 <b>실제 네트워크가 필요한</b> {@link Reason} 값(도달 불가/타임아웃/공급자 거부 등)이
 * PUT 의 HTTP 상태로 정확히 옮겨지는지 확인한다.
 *
 * <p>{@link AiCredentialControllerTest} 는 실제 {@code OpencodeProbeService} 로 SSRF 가드가 네트워크 없이 걸러내는
 * 4개 Reason(INVALID_URL/SCHEME_NOT_ALLOWED/PORT_NOT_ALLOWED/ BLOCKED_ADDRESS)을 검증하고, {@link
 * OpencodeCredentialValidationTest} 가 12개 값 전수를 순수 로직으로 검증한다. 이 파일은 그 둘 사이 — "실제 HTTP 요청이 mock 이 준
 * Reason 을 진짜로 그 상태 코드로 응답하는가"를 확인해, {@link OpencodeCredentialValidation#statusFor} 가 실제로 컨트롤러에서
 * 호출되고 있다는 배선을 증명한다(순수 유닛 테스트만으로는 그 호출부가 실제로 연결됐는지 보장하지 못한다).
 */
// OpencodePutValidator 는 @Component 라 @WebMvcTest 슬라이스에 자동으로 잡히지 않는다 — 실제 검증기를
// 올려(mock 한 OpencodeProbeService 위에서) 채팅 PUT 이 공용 검증기를 거치는 배선까지 확인한다(#707).
class AiCredentialProbeStatusMappingTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @Autowired private AiCredentialService aiCredentialService;
  // 컨트롤러 PUT 이 호스팅 선언 판정·감사(S3)를 부른다 — 이 슬라이스는 매핑만 보므로 목으로 둔다.
  @Autowired private HostingDeclarationPolicy hostingDeclarationPolicy;
  @Autowired private HostingChangeAuditor hostingChangeAuditor;
  @Autowired private OpencodeProbeService opencodeProbeService;
  @Autowired private SettingsService settingsService;
  @Autowired private PermissionService permissionService;
  @Autowired private PlatformRoleRepository platformRoleRepository;
  @Autowired private MembershipRepository membershipRepository;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;

  /**
   * 보안 리뷰 Fix1 — {@code validateOpencode} 가 이제 apiKey 유무와 무관하게 {@code
   * opencodeProbeService.validateTargetOnly(...)} 를 항상 부른다({@code AiCredentialController} javadoc
   * 참고). 이 클래스는 {@code OpencodeProbeService} 전체를 mock 하므로(실제 SSRF 가드는 {@code
   * AiCredentialControllerTest} 가 진짜 서비스로 검증한다), 스텁하지 않으면 mock 이 {@code null} 을 돌려줘 컨트롤러가 {@code
   * targetCheck.ok()} 에서 NPE 를 낸다 — 이 파일의 관심사(Reason→상태 매핑)와 무관한 실패다. 기본값을 OK 로 깔아 두고, 개별 테스트가 필요하면
   * 다시 스텁해 덮어쓴다.
   *
   * <p>{@code TargetCheck} 는 생성자가 {@code private} 이다(가드를 통과하지 않은 인스턴스를 만들 수 없게 하려는 의도 — {@code
   * OpencodeProbeService.TargetCheck} javadoc 참고). 그래서 여기서는 값을 직접 만들지 않고 mock 으로 {@code ok()=true}
   * 만 흉내 낸다.
   */
  @BeforeEach
  void stubTargetValidationOk() {
    OpencodeProbeService.TargetCheck okCheck =
        org.mockito.Mockito.mock(OpencodeProbeService.TargetCheck.class);
    when(okCheck.ok()).thenReturn(true);
    when(opencodeProbeService.validateTargetOnly(org.mockito.ArgumentMatchers.anyString()))
        .thenReturn(okCheck);
    // 실효 모델(요청 모델, 없으면 저장된 ai.model)은 실제 규칙 그대로 — 저장값은 시험마다 getValue 스텁이 정한다(WD-778).
    when(settingsService.effectiveChatModel(any())).thenCallRealMethod();
    // 컨트롤러가 저장 전 호스팅 결과(선언·전송 대상 변경)를 묻는다 — 목 기본값 null 이면 NPE 라, 매핑과 무관한 외부·불변 결과를 깐다.
    when(aiCredentialService.previewHostingOutcome(
            org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
        .thenReturn(
            new AiCredentialService.HostingOutcome(
                com.smartfirehub.securitylevel.access.ProviderHosting.EXTERNAL, false));
  }

  private void mockAuth(String... permissions) {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, 1L, false)));
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of(permissions));
  }

  private String content(Map<String, Object> body) throws Exception {
    return objectMapper.writeValueAsString(body);
  }

  private Map<String, Object> opencodeBody() {
    return Map.of(
        "agentType",
        "opencode",
        "payload",
        Map.of("providerId", "openai", "baseURL", "https://api.openai.com/v1"),
        "secret",
        Map.of("apiKey", "sk-x"));
  }

  /** 도달 불가 → 502. 브리프 Step 1의 {@code validOpencodeWithUnreachableHost()} 시나리오와 같은 값이다. */
  @Test
  void PUT_도달불가는_502() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.empty());
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(false, List.of(), "공급자에 연결할 수 없습니다", Reason.UNREACHABLE));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isBadGateway());
  }

  @Test
  void PUT_타임아웃은_504() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.empty());
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(false, List.of(), "타임아웃", Reason.TIMEOUT));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isGatewayTimeout());
  }

  @Test
  void PUT_공급자_거부는_422() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.empty());
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(false, List.of(), "공급자가 거부했습니다", Reason.PROVIDER_REJECTED));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isUnprocessableEntity());
  }

  /**
   * WD-50 — PROVIDER_REJECTED 라도 httpStatus 가 401(인증 거부, 404 아님)이면 기존대로 422 차단. 아래 {@code
   * PUT_모델목록_미지원_게이트웨이는_저장되고_경고를_반환한다()} 와 짝을 이뤄 "404 만" 경고로 낮춘다는 구분을 증명한다.
   */
  @Test
  void PUT_공급자_거부_401은_여전히_422이고_저장하지_않는다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.empty());
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(
            new ProbeResult(
                false, List.of(), "공급자가 거부했습니다 (status=401)", Reason.PROVIDER_REJECTED, 401));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isUnprocessableEntity());

    verify(settingsService, org.mockito.Mockito.never())
        .saveChatCredential(any(), any(), any(), any());
  }

  /**
   * WD-50 — {@code /models} 가 404(엔드포인트 자체가 없음)이면 "공급자가 진짜로 거부했다"와 달리 저장을 막지 않는다. 자격증명은 그대로
   * 저장되고(채팅은 /models 없이도 동작), 응답에 경고 문구가 함께 실린다.
   */
  @Test
  void PUT_모델목록_미지원_게이트웨이는_저장되고_경고를_반환한다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.empty());
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(
            new ProbeResult(
                false, List.of(), "공급자가 요청을 거부했습니다 (status=404)", Reason.PROVIDER_REJECTED, 404));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.warning").exists())
        .andExpect(jsonPath("$.updatedAtByKey").exists());

    verify(settingsService).saveChatCredential(any(), isNull(), any(), eq(1L));
  }

  /**
   * 뮤테이션 체크: 서로 다른 두 Reason(UNREACHABLE=502, PROVIDER_REJECTED=422)이 같은 상태로 뭉개지면 위 두 테스트 중 하나가 바로
   * RED 가 된다 — 이 테스트는 그 대비가 실제로 서로 다른 값임을 한 곳에서 다시 확인한다.
   */
  @Test
  void 서로_다른_reason은_서로_다른_상태다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.empty());

    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(false, List.of(), "unreachable", Reason.UNREACHABLE));
    int unreachableStatus =
        mockMvc
            .perform(
                put("/api/v1/settings/ai-credential")
                    .header("Authorization", "Bearer valid-token")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(content(opencodeBody())))
            .andReturn()
            .getResponse()
            .getStatus();

    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(false, List.of(), "rejected", Reason.PROVIDER_REJECTED));
    int rejectedStatus =
        mockMvc
            .perform(
                put("/api/v1/settings/ai-credential")
                    .header("Authorization", "Bearer valid-token")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(content(opencodeBody())))
            .andReturn()
            .getResponse()
            .getStatus();

    org.assertj.core.api.Assertions.assertThat(unreachableStatus).isNotEqualTo(rejectedStatus);
  }

  /** 프로브 성공 + 모델이 목록에 있으면 저장으로 진행한다(200) — 실패 경로만 보다가 "항상 실패 응답을 반환하도록 뮤테이션해도 초록"이 되는 함정을 막는다. */
  @Test
  void PUT_프로브가_성공하고_모델이_목록에_있으면_저장된다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("openai/gpt-4o"));
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(true, List.of("gpt-4o"), null, Reason.OK));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isOk());
  }

  /**
   * PUT 성공 경로가 실제로 저장({@code SettingsService.saveChatCredential} — WD-778 부터 채팅 자격증명 저장의 진입점)을 인증된
   * 사용자 id 로 부르는지 확인한다 — 상태 코드만 보는 테스트는 "저장을 부르지 않고 200 만 돌려주는" 뮤테이션을 잡지 못한다. {@code sdk} 처럼 프로브가
   * 필요 없는 유형으로 가장 단순한 성공 경로를 만든다. (예전엔 여기서 테넌트/플랫폼 평면 플래그를 단언했지만, #706 으로 저장 위치가 테넌트 하나뿐이라 그 인자 자체가
   * 사라졌다.)
   */
  @Test
  void PUT_은_인증된_사용자로_저장을_위임한다() throws Exception {
    mockAuth("ai:settings");

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    content(
                        Map.of(
                            "agentType",
                            "sdk",
                            "payload",
                            Map.of(),
                            "secret",
                            Map.of("apiKey", "sk-x")))))
        .andExpect(status().isOk());

    verify(settingsService).saveChatCredential(any(), isNull(), any(), eq(1L));
  }

  /**
   * 덮어쓰기 요청(기준 없음)이어도 저장에는 요청 기준(null)이 아니라 {@code pinVersions} 가 고정한 시각을 넘긴다(WD-2011) — 검증·권한 판정
   * 뒤에 끼어든 저장을 덮지 않기 위해서다.
   */
  @Test
  void PUT_은_기준이_없어도_고정한_시각을_저장에_넘긴다() throws Exception {
    mockAuth("ai:settings");
    Map<String, LocalDateTime> pinned =
        Map.of("ai.credential", LocalDateTime.of(2026, 12, 1, 9, 0));
    when(aiCredentialService.pinVersions(eq(AiCredentialSlot.CHAT), isNull())).thenReturn(pinned);

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(sdkBody())))
        .andExpect(status().isOk());

    verify(settingsService).saveChatCredential(any(), isNull(), eq(pinned), eq(1L));
  }

  /** 분류 PUT 의 짝. */
  @Test
  void 분류_PUT_은_기준이_없어도_고정한_시각을_저장에_넘긴다() throws Exception {
    mockAuth("ai:settings");
    Map<String, LocalDateTime> pinned =
        Map.of("ai.classify_credential", LocalDateTime.of(2026, 12, 1, 9, 0));
    when(aiCredentialService.pinVersions(eq(AiCredentialSlot.CLASSIFY), isNull()))
        .thenReturn(pinned);
    Map<String, Object> body = new java.util.HashMap<>(sdkBody());
    body.put("model", "claude-haiku-4-5");

    mockMvc
        .perform(
            put("/api/v1/settings/ai-classify-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(body)))
        .andExpect(status().isOk());

    verify(aiCredentialService).saveClassify(any(), eq("claude-haiku-4-5"), eq(pinned), eq(1L));
  }

  /** 프로브가 필요 없는 가장 단순한 저장 바디. */
  private Map<String, Object> sdkBody() {
    return Map.of("agentType", "sdk", "payload", Map.of(), "secret", Map.of("apiKey", "sk-x"));
  }

  /**
   * {@code ai:read} 는 실재하는 권한 코드다(V12, AI 세션 조회용) — {@code ai:settings} 와는 다른 리소스이고 더 널리 부여돼 있다. 통합
   * 테스트 픽스처는 "ADMIN(전부)" 아니면 "무권한" 둘 중 하나만 만들어 왔기 때문에, {@code @RequirePermission("ai:settings")} 를
   * {@code "ai:read"} 로 바꿔도(전혀 다른 리소스 권한으로) 그 사이를 지나는 어떤 테스트도 잡지 못했다 — 이 두 테스트가 그 틈을 메운다.
   */
  @Test
  void GET_은_ai_read_권한만으로는_403() throws Exception {
    mockAuth("ai:read");

    mockMvc
        .perform(
            get("/api/v1/settings/ai-credential").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  /**
   * #706 — {@code DELETE /api/v1/settings/ai-credential}(옛 "플랫폼 값으로 복귀")는 제거됐다. {@code ai:settings}
   * 를 가진 관리자가 불러도 삭제가 일어나지 않고 405 로 끝나야 한다 — 복귀할 플랫폼 값이 없으니 "지우기"는 곧 "AI 를 조용히 끄기"다.
   */
  @Test
  void DELETE_는_제거됐다() throws Exception {
    mockAuth("ai:settings");

    mockMvc
        .perform(
            delete("/api/v1/settings/ai-credential").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isMethodNotAllowed());
  }

  /** 프로브가 성공했지만 저장된 모델이 목록에 없으면 422 — save() 를 절대 부르지 않는다. */
  @Test
  void PUT_모델이_목록에_없으면_422이고_저장하지_않는다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("openai/does-not-exist"));
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(true, List.of("gpt-4o"), null, Reason.OK));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBody())))
        .andExpect(status().isUnprocessableEntity());

    org.mockito.Mockito.verify(settingsService, org.mockito.Mockito.never())
        .saveChatCredential(
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any(),
            org.mockito.ArgumentMatchers.any());
  }

  /**
   * 컨트롤러가 요청의 apiKey 를 <b>그대로</b> 프로브에 전달하는지(컨트롤러가 따로 해석하지 않고) — {@code /probe} 엔드포인트에서 확인한다.
   * apiKey 를 생략한 요청이 {@code probe(baseURL, null)} 로 정확히 넘어가야 한다.
   */
  @Test
  void 프로브는_apiKey_생략을_그대로_전달한다() throws Exception {
    mockAuth("ai:settings");
    when(opencodeProbeService.probe(eq("https://evil.example/v1"), isNull()))
        .thenReturn(new ProbeResult(true, List.of(), null, Reason.OK));

    mockMvc
        .perform(
            post("/api/v1/settings/ai-credential/probe")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(Map.of("baseURL", "https://evil.example/v1"))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.ok").value(true));

    verify(opencodeProbeService).probe("https://evil.example/v1", null);
  }

  // -------------------------------------------------------------------------
  // 요청 model(WD-778) — opencode 공급자 일치·목록 소속은 저장된 모델이 아니라 요청 모델로 검사한다
  // -------------------------------------------------------------------------

  /** {@link #opencodeBody()} 에 model 을 더한 바디. */
  private Map<String, Object> opencodeBodyWithModel(String model) {
    Map<String, Object> body = new java.util.HashMap<>(opencodeBody());
    body.put("model", model);
    return body;
  }

  /**
   * 리뷰 구멍 (1)·(2) — 저장된 모델이 묵은 {@code anthropic/claude-sonnet-4} 여도 요청 model({@code
   * openai/gpt-4o})이 새 공급자·목록과 맞으면 저장으로 간다. 저장은 모델과 짝으로 한 트랜잭션에 맡긴다({@code
   * SettingsService.saveChatCredential}).
   */
  @Test
  void PUT_요청_model_이_목록에_있으면_저장된_묵은_모델과_무관하게_짝으로_저장한다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("anthropic/claude-sonnet-4"));
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(true, List.of("gpt-4o"), null, Reason.OK));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBodyWithModel("openai/gpt-4o"))))
        .andExpect(status().isOk());

    verify(settingsService).saveChatCredential(any(), eq("openai/gpt-4o"), any(), eq(1L));
  }

  /**
   * 요청 model 이 프로브 목록에 없으면 422 — 소속 검사가 저장된 모델이 아니라 <b>요청 모델</b>로 돈다(저장된 {@code openai/gpt-4o} 는
   * 목록에 있으므로, 저장된 값으로 검사하면 통과해 버린다). 저장은 부르지 않는다.
   */
  @Test
  void PUT_요청_model_이_목록에_없으면_422이고_저장하지_않는다() throws Exception {
    mockAuth("ai:settings");
    when(settingsService.getValue("ai.model")).thenReturn(Optional.of("openai/gpt-4o"));
    when(opencodeProbeService.probe(
            eq(AiCredentialSlot.CHAT), any(OpencodeProbeService.TargetCheck.class), any()))
        .thenReturn(new ProbeResult(true, List.of("gpt-4o"), null, Reason.OK));

    mockMvc
        .perform(
            put("/api/v1/settings/ai-credential")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(content(opencodeBodyWithModel("openai/does-not-exist"))))
        .andExpect(status().isUnprocessableEntity());

    verify(settingsService, org.mockito.Mockito.never())
        .saveChatCredential(any(), any(), any(), any());
  }
}
