package com.smartfirehub.proactive.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.proactive.dto.CreateProactiveJobRequest;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionSummaryResponse;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.RecipientResponse;
import com.smartfirehub.proactive.dto.UpdateProactiveJobRequest;
import com.smartfirehub.proactive.exception.ProactiveJobAlreadyRunningException;
import com.smartfirehub.proactive.service.PdfExportService;
import com.smartfirehub.proactive.service.ProactiveJobService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/**
 * ProactiveJobController WebMvcTest — JaCoCo LINE 커버리지 보강용. 각 엔드포인트의 성공 경로 + 일부 에러 분기를 커버한다.
 * PermissionInterceptor가 유효 토큰 + 권한 Set을 검증하도록 JwtTokenProvider/PermissionService를 mock 처리한다.
 */
class ProactiveJobControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;
  @Autowired private ObjectMapper objectMapper;

  @Autowired private ProactiveJobService proactiveJobService;
  @Autowired private PdfExportService pdfExportService;
  @Autowired private PermissionService permissionService;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private JwtProperties jwtProperties;

  /** 인증 mock — 유효 토큰 + 주어진 권한 세트를 PermissionInterceptor가 허용하도록 세팅한다. */
  private void mockAuth(String... permissions) {
    when(jwtTokenProvider.parseAccessToken("valid-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
    when(permissionService.getUserPermissions(1L)).thenReturn(Set.of(permissions));
  }

  private ProactiveJobResponse sampleJob() {
    return new ProactiveJobResponse(
        10L,
        1L,
        null,
        null,
        "daily-report",
        "요약해줘",
        "0 0 9 * * *",
        "Asia/Seoul",
        true,
        "SCHEDULE",
        new HashMap<>(),
        null,
        null,
        LocalDateTime.now(),
        LocalDateTime.now(),
        null);
  }

  @Test
  void getJobs_returnsList() throws Exception {
    mockAuth("proactive:read");
    when(proactiveJobService.getJobs(1L)).thenReturn(List.of(sampleJob()));

    mockMvc
        .perform(get("/api/v1/proactive/jobs").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(10))
        .andExpect(jsonPath("$[0].name").value("daily-report"));
  }

  @Test
  void getJob_returnsJob() throws Exception {
    mockAuth("proactive:read");
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());

    mockMvc
        .perform(get("/api/v1/proactive/jobs/10").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(10));
  }

  @Test
  void createJob_validBody_returnsCreated() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of());
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);
    when(proactiveJobService.createJob(any(), eq(1L))).thenReturn(sampleJob());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.id").value(10));
  }

  @Test
  void createJob_unsupportedChannel_returnsBadRequest() throws Exception {
    // 지원되지 않는 전달 채널(SMS)이 config.channels에 포함되면 저장 이전에 400으로 거부한다 (#594) —
    // smart-job-manager가 프롬프트 규칙을 우회해 임의 채널을 전달하더라도 서버가 최종 방어선이 된다.
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of("SMS"));
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
  }

  @Test
  void updateJob_unsupportedChannel_returnsBadRequest() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of("SMS"));
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest(null, null, null, null, null, null, null, config);

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
  }

  /** WD-1474: 형식이 섞인 channels·type 없는 항목은 저장 전에 400 으로 거부한다. */
  @Test
  void createAndUpdateJob_malformedChannels_returnsBadRequest() throws Exception {
    mockAuth("proactive:write");
    List<Object> bad =
        List.of(
            List.of("CHAT", Map.of("type", "SMS")),
            List.of(Map.of("recipientEmails", List.of("a@b.com"))),
            // 지원 type 만으로 섞인 형식
            List.of("CHAT", Map.of("type", "EMAIL", "recipientEmails", List.of("x@y.com"))),
            // 목록이 아닌 channels
            "SMS");
    for (Object channels : bad) {
      Map<String, Object> config = new HashMap<>();
      config.put("channels", channels);
      CreateProactiveJobRequest create =
          new CreateProactiveJobRequest(
              "daily", "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);
      mockMvc
          .perform(
              post("/api/v1/proactive/jobs")
                  .header("Authorization", "Bearer valid-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(create)))
          .andExpect(status().isBadRequest());
      UpdateProactiveJobRequest update =
          new UpdateProactiveJobRequest(null, null, null, null, null, null, null, config);
      mockMvc
          .perform(
              put("/api/v1/proactive/jobs/10")
                  .header("Authorization", "Bearer valid-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(update)))
          .andExpect(status().isBadRequest());
    }
  }

  /** WD-1471: 읽기는 대소문자를 가리지 않지만 저장은 정식(대문자) 표기만 받는다 — 소문자 type 은 웹 편집기와 어긋나므로 400. */
  @Test
  void createJob_lowercaseChannelType_returnsBadRequest() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put(
        "channels",
        List.of(
            Map.of("type", "email", "recipientUserIds", List.of(), "recipientEmails", List.of())));
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
  }

  /** WD-1471: 수정 API 도 생성과 같게 소문자 채널 type 을 400 으로 거부한다. */
  @Test
  void updateJob_lowercaseChannelType_returnsBadRequest() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of("chat"));
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest(null, null, null, null, null, null, null, config);

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
  }

  /** WD-1476: 받는 사람 필드가 목록이 아니면 저장 검증에서 400 — 수정 전에는 저장돼 실행 때 수신자가 빠졌다(그 전에는 500). */
  @Test
  void createJob_nonListRecipientFields_returns400() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> channel = new HashMap<>();
    channel.put("type", "EMAIL");
    channel.put("recipientEmails", "a@b.com");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of(channel));
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-1476: 수정(PUT) 경로도 같은 검증 — config 가 있을 때 목록 아닌 받는 사람 필드는 400. */
  @Test
  void updateJob_nonListRecipientFields_returns400() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> channel = new HashMap<>();
    channel.put("type", "EMAIL");
    channel.put("recipientEmails", "a@b.com");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of(channel));
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest(null, null, null, null, null, null, null, config);

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
    verify(proactiveJobService, never()).updateJob(anyLong(), any(), anyLong());
  }

  /** WD-1490: attachPdf 가 불리언이 아니면("true") 저장 검증에서 400 — 수정 전에는 저장돼 PDF 첨부가 조용히 빠졌다. */
  @Test
  void createJob_nonBooleanAttachPdf_returns400() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> channel = new HashMap<>();
    channel.put("type", "EMAIL");
    channel.put("attachPdf", "true");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of(channel));
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest());
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** 수정은 200 + 새 수정 시각 — 웹이 다음 저장의 낙관적 잠금 기준으로 쓴다(WD-364, 예전에는 204). */
  @Test
  void updateJob_withNullConfig_returnsSavedUpdatedAt() throws Exception {
    mockAuth("proactive:write");
    // config=null 분기 — ProactiveConfigParser를 타지 않는 경로
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest("new-name", null, null, null, null, null, null, null);
    when(proactiveJobService.updateJob(eq(10L), any(), eq(1L)))
        .thenReturn(LocalDateTime.of(2026, 10, 30, 10, 0, 0, 123_456_000));

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updatedAt").value("2026-10-30T10:00:00.123456"));
  }

  /** [WD-136] 화면이 보내는 {@code templateId:null, clearTemplate:true} JSON 이 해제 플래그로 서비스에 전달된다. */
  @Test
  void updateJob_clearTemplateJson_passesFlagToService() throws Exception {
    mockAuth("proactive:write");
    when(proactiveJobService.updateJob(eq(10L), any(), eq(1L))).thenReturn(LocalDateTime.now());

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\":\"n\",\"templateId\":null,\"clearTemplate\":true}"))
        .andExpect(status().isOk());

    ArgumentCaptor<UpdateProactiveJobRequest> captor =
        ArgumentCaptor.forClass(UpdateProactiveJobRequest.class);
    verify(proactiveJobService).updateJob(eq(10L), captor.capture(), eq(1L));
    assertThat(captor.getValue().templateId()).isNull();
    assertThat(captor.getValue().clearTemplate()).isTrue();
  }

  /** NBSP 계열만인 이름의 만들기는 400 — 다듬으면 빈 이름이 되므로 서비스까지 가지 않는다(WD-1085). */
  @ParameterizedTest
  @ValueSource(strings = {"\u00A0", "\u2007", "\u202F", "\u3000\u00A0", "\u200B", "\u2060\uFEFF"})
  void createJob_blankUnicodeName_returns400(String name) throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            name, "요약해줘", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", Map.of());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));

    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-1104: 프롬프트가 폭 없는 문자·NBSP 만이면 만들기도 400 — 수정(WD-1080)과 같은 공백 판정, 서비스 미호출. */
  @ParameterizedTest
  @ValueSource(strings = {"\u200B", "\u00A0", "\u3000\u200B", "\u2060\uFEFF"})
  void createJob_blankUnicodePrompt_returns400(String prompt) throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "정상 이름", prompt, null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", Map.of());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.prompt").value("프롬프트를 비울 수 없습니다."))
        .andExpect(jsonPath("$.errors.name").doesNotExist());

    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-1104: 글자 앞뒤에 보이지 않는 문자가 붙은 프롬프트는 글자가 있으므로 만들어진다. */
  @Test
  void createJob_promptWithInvisibleEdges_returnsCreated() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of());
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", "\u200B요약해줘 ", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);
    when(proactiveJobService.createJob(any(), eq(1L))).thenReturn(sampleJob());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isCreated());
    // 글자가 있으면 검증을 지나 서비스까지 간다(WD-1104)
    verify(proactiveJobService).createJob(any(), eq(1L));
  }

  /** WD-1114: 프롬프트가 빈 값("")·공백뿐이어도 한 문구로 거절한다 — @NotBlank 기본 문구가 아니라 TextRules 문구. */
  @ParameterizedTest
  @ValueSource(strings = {"", "   "})
  void createJob_emptyOrSpacePrompt_returnsKoreanMessage(String prompt) throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", prompt, null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", Map.of());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.prompt").value("프롬프트를 비울 수 없습니다."));
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-1114: 이름이 빈 값("")이어도 TextRules 문구 하나로 거절한다. */
  @Test
  void createJob_emptyName_returnsKoreanMessage() throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "", "분석", null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", Map.of());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-1104: prompt 가 null 이어도 같은 문구로 거절한다(WD-1114). */
  @Test
  void createJob_missingPrompt_returns400NotBlank() throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        new CreateProactiveJobRequest(
            "daily", null, null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", Map.of());

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.prompt").value("프롬프트를 비울 수 없습니다."));
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-1080: 수정으로 이름을 빈 문자열·공백(전각·NBSP 포함)만으로 바꿀 수 없다 — 400, 서비스 미호출. */
  @ParameterizedTest
  @ValueSource(strings = {"", "   ", " \n\t", "　　", " "})
  void updateJob_blankName_returns400(String name) throws Exception {
    mockAuth("proactive:write");

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(Map.of("name", name))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("이름을 비울 수 없습니다."));

    verify(proactiveJobService, never()).updateJob(anyLong(), any(), anyLong());
  }

  /** WD-1080: 프롬프트도 빈 값·공백만으로 바꿀 수 없다 — 이름은 정상이므로 name 오류는 없어야 한다. */
  @ParameterizedTest
  @ValueSource(strings = {"", "   ", " \n\t", "　　", " "})
  void updateJob_blankPrompt_returns400(String prompt) throws Exception {
    mockAuth("proactive:write");

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(Map.of("name", "정상 이름", "prompt", prompt))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.prompt").value("프롬프트를 비울 수 없습니다."))
        .andExpect(jsonPath("$.errors.name").doesNotExist());

    verify(proactiveJobService, never()).updateJob(anyLong(), any(), anyLong());
  }

  /** WD-1080: 이름·프롬프트를 생략한 부분 수정과 앞뒤 공백·줄바꿈이 섞인 정상 값은 그대로 통과한다. */
  @Test
  void updateJob_partialWithoutNameOrPrompt_passes() throws Exception {
    mockAuth("proactive:write");
    when(proactiveJobService.updateJob(eq(10L), any(), eq(1L))).thenReturn(LocalDateTime.now());

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":false}"))
        .andExpect(status().isOk());

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        Map.of("name", "  매출 알림  ", "prompt", "분석\n해 줘"))))
        .andExpect(status().isOk());

    verify(proactiveJobService, times(2)).updateJob(eq(10L), any(), eq(1L));
  }

  @Test
  void updateJob_withConfig_returnsOk() throws Exception {
    mockAuth("proactive:write");
    Map<String, Object> config = new HashMap<>();
    config.put("channels", List.of());
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest(null, null, null, null, null, null, null, config);
    when(proactiveJobService.updateJob(eq(10L), any(), eq(1L))).thenReturn(LocalDateTime.now());

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk());
  }

  @Test
  void deleteJob_returnsNoContent() throws Exception {
    // WD-192: 내 작업 삭제는 읽기 권한만으로 된다 — 쓰기 권한을 잃은 작성자도 자기 작업을 정리할 수 있어야 한다
    mockAuth("proactive:read");
    doNothing().when(proactiveJobService).deleteJob(10L, 1L);

    mockMvc
        .perform(delete("/api/v1/proactive/jobs/10").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNoContent());
  }

  @Test
  void executeJob_returnsAccepted() throws Exception {
    mockAuth("proactive:write");
    doNothing().when(proactiveJobService).startRun(10L, 1L, null);

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs/10/execute").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isAccepted());
  }

  /**
   * Job이 이미 실행 중일 때 startRun(슬롯 획득 + 제출, WD-778)이 ProactiveJobAlreadyRunningException을 던지면 409
   * Conflict를 반환해야 한다 (#149).
   */
  @Test
  void executeJob_whenAlreadyRunning_returnsConflict() throws Exception {
    mockAuth("proactive:write");
    doThrow(new ProactiveJobAlreadyRunningException())
        .when(proactiveJobService)
        .startRun(10L, 1L, null);

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs/10/execute").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isConflict())
        // 영어 용어·내부 번호 없는 한국어 안내와 화면이 구분할 코드(WD-368)
        .andExpect(jsonPath("$.message").value("이미 실행 중인 작업입니다. 끝나면 실행 이력에서 결과를 확인하세요"))
        .andExpect(jsonPath("$.code").value("PROACTIVE_JOB_ALREADY_RUNNING"));
  }

  @Test
  void getExecutions_returnsList() throws Exception {
    mockAuth("proactive:read");
    ProactiveJobExecutionSummaryResponse exec =
        new ProactiveJobExecutionSummaryResponse(
            99L,
            10L,
            "COMPLETED",
            LocalDateTime.now(),
            LocalDateTime.now(),
            null,
            null,
            LocalDateTime.now(),
            null);
    when(proactiveJobService.getExecutions(eq(10L), eq(1L), anyInt(), anyInt()))
        .thenReturn(List.of(exec));

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].id").value(99))
        // 목록 응답은 경량 뷰이므로 리포트 본문(result) 필드 자체가 없어야 한다 (#604)
        .andExpect(jsonPath("$[0].result").doesNotExist());
  }

  @Test
  void getExecution_whenBelongsToJob_returnsExecution() throws Exception {
    mockAuth("proactive:read");
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());
    ProactiveJobExecutionResponse exec =
        new ProactiveJobExecutionResponse(
            99L,
            10L,
            "COMPLETED",
            LocalDateTime.now(),
            LocalDateTime.now(),
            null,
            null,
            null,
            LocalDateTime.now(),
            null);
    when(proactiveJobService.getExecution(99L)).thenReturn(exec);

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(99));
  }

  @Test
  void getExecution_whenMismatchedJob_returnsNotFound() throws Exception {
    mockAuth("proactive:read");
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());
    // jobId(10) != execution.jobId(77) 분기 — 404
    ProactiveJobExecutionResponse exec =
        new ProactiveJobExecutionResponse(
            99L,
            77L,
            "COMPLETED",
            LocalDateTime.now(),
            LocalDateTime.now(),
            null,
            null,
            null,
            LocalDateTime.now(),
            null);
    when(proactiveJobService.getExecution(99L)).thenReturn(exec);

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("실행을 찾을 수 없습니다."));
    // 짝이 안 맞으면 등급 판정까지 가지 않는다 (WD-1088)
    verify(proactiveJobService, never()).requireReportViewable(any(), anyLong());
  }

  /**
   * WD-249 — 한글 제목 리포트 PDF 다운로드에도 내보내기와 같은 Content-Disposition(ASCII 대체 filename + UTF-8
   * filename*)이 실린다. 예전엔 filename* 만 있어 그것을 모르는 클라이언트는 이름을 못 받았다.
   */
  @Test
  void downloadExecutionPdf_koreanTitle_setsAsciiSafeContentDisposition() throws Exception {
    mockAuth("proactive:read");
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());
    ProactiveJobExecutionResponse exec =
        new ProactiveJobExecutionResponse(
            99L,
            10L,
            "COMPLETED",
            LocalDateTime.now(),
            LocalDateTime.now(),
            null,
            Map.of("title", "일일 보고서"),
            null,
            LocalDateTime.now(),
            null);
    when(proactiveJobService.getExecution(99L)).thenReturn(exec);
    when(pdfExportService.generatePdf(any(), eq("daily-report"), any(), any()))
        .thenReturn(new byte[] {1, 2});

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/pdf")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(
            header()
                .string(
                    "Content-Disposition",
                    "attachment; filename=\"______.pdf\"; filename*=UTF-8''"
                        + "%EC%9D%BC%EC%9D%BC_%EB%B3%B4%EA%B3%A0%EC%84%9C.pdf"));
  }

  /**
   * WD-344 — PDF 머리 시각은 내려받은 순간이 아니라 실행 완료 시각이다. 컨트롤러가 실행의 completedAt(UTC)과 작업 시간대를 PDF 생성에 넘기는지
   * 고정한다(예전엔 PdfExportService 가 매번 LocalDateTime.now() 를 찍었다).
   */
  @Test
  void downloadExecutionPdf_passesExecutionCompletedAtAndJobTimezone() throws Exception {
    mockAuth("proactive:read");
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());
    LocalDateTime completedAt = LocalDateTime.of(2026, 10, 28, 13, 6, 18);
    ProactiveJobExecutionResponse exec =
        new ProactiveJobExecutionResponse(
            99L,
            10L,
            "COMPLETED",
            completedAt.minusMinutes(1),
            completedAt,
            null,
            Map.of("title", "일일 보고서"),
            null,
            completedAt.minusMinutes(1),
            null);
    when(proactiveJobService.getExecution(99L)).thenReturn(exec);
    when(pdfExportService.generatePdf(any(), eq("daily-report"), any(), any()))
        .thenReturn(new byte[] {1, 2});

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/pdf")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());

    verify(pdfExportService)
        .generatePdf(any(), eq("daily-report"), eq(completedAt), eq("Asia/Seoul"));
  }

  /** WD-1088 — PDF·HTML 의 작업·실행 짝 불일치는 404 「실행을 찾을 수 없습니다.」, 등급 판정보다 먼저(남의 실행 id 로 등급을 떠보지 못하게). */
  @ParameterizedTest
  @ValueSource(strings = {"pdf", "html"})
  void report_whenMismatchedJob_returns404BeforeLevelCheck(String kind) throws Exception {
    mockExecutionForReport(77L, "COMPLETED", Map.of("title", "t"));
    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/" + kind)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("실행을 찾을 수 없습니다."));
    verify(proactiveJobService, never()).requireReportExportable(any(), anyLong());
    verify(proactiveJobService, never()).requireReportViewable(any(), anyLong());
  }

  private void mockExecutionForReport(String status, Map<String, Object> result) {
    mockExecutionForReport(10L, status, result);
  }

  private void mockExecutionForReport(Long jobId, String status, Map<String, Object> result) {
    mockAuth("proactive:read");
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());
    when(proactiveJobService.getExecution(99L))
        .thenReturn(
            new ProactiveJobExecutionResponse(
                99L,
                jobId,
                status,
                LocalDateTime.now(),
                null,
                null,
                result,
                null,
                LocalDateTime.now(),
                null));
  }

  /** WD-1088 — 완료 아님은 PDF·HTML 모두 원인 문구가 든 400. */
  @ParameterizedTest
  @ValueSource(strings = {"pdf", "html"})
  void report_whenNotCompleted_returns400WithMessage(String kind) throws Exception {
    mockExecutionForReport("RUNNING", Map.of("title", "t"));
    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/" + kind)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("완료된 실행만 리포트를 열거나 내려받을 수 있습니다."));
  }

  /** WD-1088 — 완료인데 result 가 없으면 PDF·HTML 모두 원인 문구가 든 400. */
  @ParameterizedTest
  @ValueSource(strings = {"pdf", "html"})
  void report_whenResultNull_returns400WithMessage(String kind) throws Exception {
    mockExecutionForReport("COMPLETED", null);
    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/" + kind)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("이 실행에는 리포트 결과가 없습니다."));
  }

  /**
   * WD-1088 — 등급 판정(403)이 완료 검사(400)보다 먼저다: 등급을 못 보는 진행 중 실행은 400 이 아니라 403. 완료 여부로 등급을 떠보지 못하게 하는
   * 기존 순서를 고정한다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"pdf", "html"})
  void report_whenLevelBlockedAndNotCompleted_returns403(String kind) throws Exception {
    mockExecutionForReport("RUNNING", Map.of("title", "t"));
    CodedApiException blocked =
        new CodedApiException(HttpStatus.FORBIDDEN, "REPORT_LEVEL_BLOCKED", "등급 차단");
    if (kind.equals("pdf")) {
      doThrow(blocked).when(proactiveJobService).requireReportExportable(any(), anyLong());
    } else {
      when(proactiveJobService.requireReportViewable(any(), anyLong())).thenThrow(blocked);
    }
    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/" + kind)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden());
  }

  /** WD-1088 — HTML 본문이 공백뿐이면 원인 문구가 든 404. */
  @Test
  void getExecutionHtml_whenHtmlBlank_returns404WithMessage() throws Exception {
    mockExecutionForReport("COMPLETED", Map.of("htmlContent", "  "));
    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/executions/99/html")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("이 실행에는 HTML 리포트가 없습니다."));
  }

  @Test
  void getAnomalyEvents_returnsList() throws Exception {
    mockAuth("proactive:read");
    // 소유권 검증 — 정상 소유자 케이스 (#150)
    when(proactiveJobService.getJob(10L, 1L)).thenReturn(sampleJob());
    when(proactiveJobService.getAnomalyEvents(anyLong(), anyInt())).thenReturn(List.of());

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/anomaly-events")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk());
  }

  @Test
  void getAnomalyEvents_nonOwner_returnsNotFound() throws Exception {
    // #150: 다른 사용자의 Job ID로 anomaly-events 조회 시 404 — 소유권 검증으로 정보 누출 차단
    mockAuth("proactive:read");
    // WD-1448: 404 안내는 예외 상수의 새 문구만 — 내부 영문 용어·원시 ID 가 메시지에 없는지 고정
    var notFound = new com.smartfirehub.proactive.exception.ProactiveJobNotFoundException();
    assertThat(notFound).hasMessageContaining("스마트 작업을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");
    when(proactiveJobService.getJob(10L, 1L)).thenThrow(notFound);

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/10/anomaly-events")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isNotFound());
    // getAnomalyEvents가 호출되지 않았는지 확인 — 소유권 검증 실패 시 데이터 조회 자체가 발생하면 안 됨
    org.mockito.Mockito.verify(proactiveJobService, org.mockito.Mockito.never())
        .getAnomalyEvents(anyLong(), anyInt());
  }

  @Test
  void searchRecipients_returnsList() throws Exception {
    mockAuth("proactive:write");
    when(proactiveJobService.searchRecipients("", null))
        .thenReturn(List.of(new RecipientResponse(1L, "Alice", "alice@example.com")));

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/recipients").header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].email").value("alice@example.com"));
  }

  // 회귀 테스트 (#555): userIds로 조회하면 검색어 없이도 해당 ID들의 수신자 정보를 그대로 반환한다 —
  // UserCombobox가 저장된 selectedUserIds를 마운트 시 하이드레이션할 때 쓰는 경로.
  @Test
  void searchRecipients_withUserIds_returnsThoseUsersIgnoringSearch() throws Exception {
    mockAuth("proactive:write");
    when(proactiveJobService.searchRecipients("", List.of(1L, 2L)))
        .thenReturn(
            List.of(
                new RecipientResponse(1L, "Alice", "alice@example.com"),
                new RecipientResponse(2L, "Bob", "bob@example.com")));

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/recipients?userIds=1&userIds=2")
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$[0].email").value("alice@example.com"))
        .andExpect(jsonPath("$[1].email").value("bob@example.com"));
  }

  // WD-1310: 수신자 검색은 멤버 이름·이메일(user:read 데이터)을 돌려주므로 읽기 전용 권한자에겐 막는다 —
  // 검색어 경로와 userIds 하이드레이션 경로가 같은 핸들러라 둘 다 같은 쓰기 권한을 요구하는지 함께 고정한다.
  @ParameterizedTest
  @ValueSource(strings = {"search=example", "userIds=1&userIds=2"})
  void searchRecipients_readOnly_returns403(String query) throws Exception {
    mockAuth("proactive:read");

    mockMvc
        .perform(
            get("/api/v1/proactive/jobs/recipients?" + query)
                .header("Authorization", "Bearer valid-token"))
        .andExpect(status().isForbidden())
        .andExpect(
            jsonPath("$.message")
                .value(org.hamcrest.Matchers.containsString("(필요 권한: proactive:write)")));
    verify(proactiveJobService, never()).searchRecipients(any(), any());
  }

  // ── WD-425: 이름·프롬프트·config 크기 상한 ────────────────────────────────────

  /** 직렬화 크기가 정확히 {@code bytes} 인 작업 config — 빈 채널 목록 + "pad" 값으로 맞춘다(ASCII 라 글자 수 = 바이트 수). */
  private Map<String, Object> jobConfigOfBytes(long bytes) throws Exception {
    Map<String, Object> config = new LinkedHashMap<>();
    config.put("channels", List.of());
    config.put("pad", "");
    int base = objectMapper.writeValueAsBytes(config).length;
    config.put("pad", "x".repeat((int) (bytes - base)));
    return config;
  }

  private CreateProactiveJobRequest createRequest(String prompt, Map<String, Object> config) {
    return new CreateProactiveJobRequest(
        "daily", prompt, null, "0 0 9 * * *", "Asia/Seoul", null, "SCHEDULE", config);
  }

  /** WD-425: 프롬프트 10,000자 · config 64KB 정확히 상한이면 생성된다. */
  @Test
  void createJob_promptAndConfigAtLimit_returnsCreated() throws Exception {
    mockAuth("proactive:write");
    when(proactiveJobService.createJob(any(), eq(1L))).thenReturn(sampleJob());
    CreateProactiveJobRequest req =
        createRequest(
            "가".repeat(CreateProactiveJobRequest.PROMPT_MAX_LENGTH),
            jobConfigOfBytes(CreateProactiveJobRequest.CONFIG_MAX_BYTES));

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isCreated());
  }

  /** WD-425: 프롬프트가 10,000자를 넘으면 400 + 한국어 사유. */
  @Test
  void createJob_promptOverLimit_returns400() throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        createRequest(
            "가".repeat(CreateProactiveJobRequest.PROMPT_MAX_LENGTH + 1), jobConfigOfBytes(1024));

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.prompt").value("분석 프롬프트는 10,000자 이내여야 합니다"));
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-425: config 가 64KB 를 넘으면 400 + 한국어 사유. */
  @Test
  void createJob_configOverLimit_returns400() throws Exception {
    mockAuth("proactive:write");
    CreateProactiveJobRequest req =
        createRequest("요약해줘", jobConfigOfBytes(CreateProactiveJobRequest.CONFIG_MAX_BYTES + 1));

    mockMvc
        .perform(
            post("/api/v1/proactive/jobs")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.config").value("작업 설정(config)이 너무 큽니다(최대 64KB)."));
    verify(proactiveJobService, never()).createJob(any(), anyLong());
  }

  /** WD-425: 수정 요청도 검증한다 — 이름 200자·프롬프트 10,000자·config 64KB 초과는 각각 400. */
  @Test
  void updateJob_overLimits_returns400() throws Exception {
    mockAuth("proactive:write");
    UpdateProactiveJobRequest longName =
        new UpdateProactiveJobRequest(
            "가".repeat(CreateProactiveJobRequest.NAME_MAX_LENGTH + 1),
            null,
            null,
            null,
            null,
            null,
            null,
            null);
    UpdateProactiveJobRequest longPrompt =
        new UpdateProactiveJobRequest(
            null,
            "가".repeat(CreateProactiveJobRequest.PROMPT_MAX_LENGTH + 1),
            null,
            null,
            null,
            null,
            null,
            null);
    UpdateProactiveJobRequest bigConfig =
        new UpdateProactiveJobRequest(
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            jobConfigOfBytes(CreateProactiveJobRequest.CONFIG_MAX_BYTES + 1));

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(longName)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("작업 이름은 200자 이내여야 합니다"));
    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(longPrompt)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.prompt").value("분석 프롬프트는 10,000자 이내여야 합니다"));
    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(bigConfig)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.config").value("작업 설정(config)이 너무 큽니다(최대 64KB)."));
    verify(proactiveJobService, never()).updateJob(anyLong(), any(), anyLong());
  }

  /** WD-425: 수정 요청이 정확히 상한(이름 200자·프롬프트 10,000자·config 64KB)이면 200. */
  @Test
  void updateJob_atLimits_returnsOk() throws Exception {
    mockAuth("proactive:write");
    when(proactiveJobService.updateJob(eq(10L), any(), eq(1L))).thenReturn(LocalDateTime.now());
    UpdateProactiveJobRequest req =
        new UpdateProactiveJobRequest(
            "가".repeat(CreateProactiveJobRequest.NAME_MAX_LENGTH),
            "가".repeat(CreateProactiveJobRequest.PROMPT_MAX_LENGTH),
            null,
            null,
            null,
            null,
            null,
            jobConfigOfBytes(CreateProactiveJobRequest.CONFIG_MAX_BYTES));

    mockMvc
        .perform(
            put("/api/v1/proactive/jobs/10")
                .header("Authorization", "Bearer valid-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(req)))
        .andExpect(status().isOk());
  }
}
