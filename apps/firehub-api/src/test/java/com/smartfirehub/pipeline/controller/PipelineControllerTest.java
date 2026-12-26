package com.smartfirehub.pipeline.controller;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.validation.DescriptionLimits;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.pipeline.dto.*;
import com.smartfirehub.pipeline.exception.PipelineAlreadyRunningException;
import com.smartfirehub.pipeline.service.ApiCallPreviewService;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.pipeline.service.TriggerService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.WebMvcSliceTestBase;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

@SuppressWarnings("null")
class PipelineControllerTest extends WebMvcSliceTestBase {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @Autowired private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;

  @Autowired private ObjectMapper objectMapper;

  @Autowired private PipelineService pipelineService;

  @Autowired private TriggerService triggerService;

  @Autowired private ApiCallPreviewService apiCallPreviewService;

  @Autowired private JwtTokenProvider jwtTokenProvider;

  @Autowired private JwtProperties jwtProperties;

  @Autowired private PermissionService permissionService;

  @BeforeEach
  void setUp() {
    when(jwtTokenProvider.parseAccessToken("test-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(1L, null, false)));
    when(permissionService.getUserPermissions(1L))
        .thenReturn(
            Set.of(
                "pipeline:read",
                "pipeline:write",
                "pipeline:delete",
                "pipeline:execute",
                "trigger:read"));
  }

  @Test
  void getPipelines_withPermission_returnsPageResponse() throws Exception {
    PipelineResponse pipeline =
        new PipelineResponse(
            1L, "ETL Daily", "Daily ETL run", true, "testuser", 3, 2, LocalDateTime.now());
    PageResponse<PipelineResponse> page = new PageResponse<>(List.of(pipeline), 0, 20, 1, 1);

    when(pipelineService.getPipelines(anyInt(), anyInt())).thenReturn(page);

    mockMvc
        .perform(get("/api/v1/pipelines").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].name").value("ETL Daily"))
        .andExpect(jsonPath("$.totalElements").value(1));
  }

  /** WD-532: 실행 이력은 page/size 를 서비스로 넘기고 PageResponse(총 건수 포함)로 답한다. */
  @Test
  void getExecutions_passesPageAndSize_returnsPageResponse() throws Exception {
    PipelineExecutionResponse exec =
        new PipelineExecutionResponse(
            7L, 1L, "COMPLETED", "tester", null, null, LocalDateTime.now(), "MANUAL", null, null);
    when(pipelineService.getExecutionsByPipelineId(1L, 2, 10))
        .thenReturn(new PageResponse<>(List.of(exec), 2, 10, 21, 3));

    mockMvc
        .perform(
            get("/api/v1/pipelines/1/executions")
                .param("page", "2")
                .param("size", "10")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.content[0].id").value(7))
        .andExpect(jsonPath("$.totalElements").value(21))
        .andExpect(jsonPath("$.totalPages").value(3));
  }

  /** WD-532: 파라미터가 없으면 첫 페이지 20건, 상한(200)을 넘는 size 는 400 이다. */
  @Test
  void getExecutions_defaultsAndUpperBound() throws Exception {
    when(pipelineService.getExecutionsByPipelineId(1L, 0, 20))
        .thenReturn(new PageResponse<>(List.of(), 0, 20, 0, 0));
    mockMvc
        .perform(get("/api/v1/pipelines/1/executions").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.size").value(20));

    mockMvc
        .perform(
            get("/api/v1/pipelines/1/executions")
                .param("size", "1000")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest());
    verify(pipelineService, never()).getExecutionsByPipelineId(anyLong(), anyInt(), eq(1000));
  }

  @Test
  void createPipeline_withPermission_returnsCreated() throws Exception {
    CreatePipelineRequest request =
        new CreatePipelineRequest("ETL Daily", "Daily ETL run", List.of());
    PipelineDetailResponse detail =
        new PipelineDetailResponse(
            1L,
            "ETL Daily",
            "Daily ETL run",
            true,
            "testuser",
            List.of(),
            LocalDateTime.now(),
            LocalDateTime.now(),
            "testuser");

    when(pipelineService.createPipeline(any(CreatePipelineRequest.class), anyLong()))
        .thenReturn(detail);

    mockMvc
        .perform(
            post("/api/v1/pipelines")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(request)))
        .andExpect(status().isCreated())
        .andExpect(jsonPath("$.name").value("ETL Daily"))
        .andExpect(jsonPath("$.id").value(1));
  }

  /**
   * WD-154 — 스텝 출력 컬럼 저장 검증 실패(서비스의 {@link IllegalArgumentException})는 생성·수정 모두 400 과 스텝 이름이 담긴 한국어
   * 문구로 응답한다. 웹 편집기·AI 에이전트 도구가 이 message 를 그대로 보여 준다.
   */
  @Test
  void createPipeline_stepColumnValidationFailure_returnsBadRequestWithKoreanMessage()
      throws Exception {
    String message = "스텝 'API 호출': 출력 데이터셋에 없는 컬럼입니다: no_such_col";
    when(pipelineService.createPipeline(any(CreatePipelineRequest.class), anyLong()))
        .thenThrow(new IllegalArgumentException(message));

    mockMvc
        .perform(
            post("/api/v1/pipelines")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreatePipelineRequest("p", null, List.of()))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  @Test
  void updatePipeline_stepColumnValidationFailure_returnsBadRequestWithKoreanMessage()
      throws Exception {
    String message = "스텝 'API 호출': 비어 있는 매핑 행이 있습니다 — 채우거나 삭제하세요";
    org.mockito.Mockito.doThrow(new IllegalArgumentException(message))
        .when(pipelineService)
        .updatePipeline(eq(1L), any(UpdatePipelineRequest.class), anyLong());

    mockMvc
        .perform(
            put("/api/v1/pipelines/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdatePipelineRequest("p", null, true, List.of()))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value(message));
  }

  @Test
  void getPipelineById_withPermission_returnsDetail() throws Exception {
    PipelineDetailResponse detail =
        new PipelineDetailResponse(
            1L,
            "ETL Daily",
            "Daily ETL run",
            true,
            "testuser",
            List.of(),
            LocalDateTime.now(),
            LocalDateTime.now(),
            "testuser");

    when(pipelineService.getPipelineById(1L)).thenReturn(detail);

    mockMvc
        .perform(get("/api/v1/pipelines/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.id").value(1))
        .andExpect(jsonPath("$.name").value("ETL Daily"));
  }

  @Test
  void deletePipeline_withPermission_returnsNoContent() throws Exception {
    mockMvc
        .perform(delete("/api/v1/pipelines/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());

    // 호출자를 함께 넘겨 볼 수 없는 임시 데이터셋 판정을 받게 한다(WD-310)
    verify(pipelineService).deletePipeline(eq(1L), anyLong());
  }

  /** 진행 중 실행이 있으면 삭제를 409 와 한국어 안내 문구로 거부한다(WD-437). */
  @Test
  void deletePipeline_withActiveExecution_returnsConflictWithMessage() throws Exception {
    org.mockito.Mockito.doThrow(
            new com.smartfirehub.pipeline.exception.PipelineExecutionActiveException(false))
        .when(pipelineService)
        .deletePipeline(eq(1L), anyLong());

    mockMvc
        .perform(delete("/api/v1/pipelines/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("실행 중에는 삭제할 수 없습니다. 실행을 취소한 뒤 삭제하세요"))
        .andExpect(jsonPath("$.code").value("PIPELINE_EXECUTION_ACTIVE"));
  }

  /** 이미 대기·실행 중인 파이프라인을 수동 실행하면 409 와 오류 코드·안내 문구로 거부한다(WD-825). */
  @Test
  void executePipeline_alreadyRunning_returns409WithCode() throws Exception {
    when(pipelineService.executePipeline(eq(1L), anyLong(), eq("MANUAL"), isNull()))
        .thenThrow(new PipelineAlreadyRunningException(false));

    mockMvc
        .perform(post("/api/v1/pipelines/1/execute").header("Authorization", "Bearer test-token"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.code").value("PIPELINE_ALREADY_RUNNING"))
        .andExpect(jsonPath("$.message").value(PipelineAlreadyRunningException.MESSAGE));
  }

  /** 삭제 영향 조회(WD-170) — 함께 지워질 자동 생성 임시 데이터셋 개수를 그대로 내보낸다. */
  @Test
  void getDeleteImpact_withPermission_returnsTempDatasetCount() throws Exception {
    when(pipelineService.getDeleteImpact(eq(1L), anyLong()))
        .thenReturn(
            new PipelineDeleteImpactResponse(
                2,
                true,
                com.smartfirehub.pipeline.repository.PipelineExecutionRepository
                    .ActiveExecutionState.ACTIVE,
                java.util.List.of(
                    new PipelineDeleteImpactResponse.DownstreamChainTrigger(
                        7L, "A 끝나면 실행", 3L, "하류 파이프라인"))));

    mockMvc
        .perform(
            get("/api/v1/pipelines/1/delete-impact").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.tempDatasetCount").value(2))
        .andExpect(jsonPath("$.hasHiddenTempDatasets").value(true))
        // 진행 중 실행 안내(WD-437) — 확인 창이 삭제를 막는 데 쓴다.
        .andExpect(jsonPath("$.activeExecution").value("ACTIVE"))
        // 삭제하면 꺼질 하류 연쇄 트리거(WD-419) — 확인 창이 목록으로 보여 준다.
        .andExpect(jsonPath("$.downstreamChainTriggers[0].triggerId").value(7))
        .andExpect(jsonPath("$.downstreamChainTriggers[0].triggerName").value("A 끝나면 실행"))
        .andExpect(jsonPath("$.downstreamChainTriggers[0].pipelineId").value(3))
        .andExpect(jsonPath("$.downstreamChainTriggers[0].pipelineName").value("하류 파이프라인"));
  }

  @Test
  void getPipelines_withoutAuth_returnsUnauthorized() throws Exception {
    mockMvc.perform(get("/api/v1/pipelines")).andExpect(status().isUnauthorized());
  }

  // --- 전체 재생성/재읽기 예약 API (Task 7) ---

  @Test
  void reserveFullRebuild_withPermission_returnsNoContent() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/pipelines/1/steps/2/full-rebuild")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());

    verify(pipelineService).setFullRebuildPending(1L, 2L, true);
  }

  @Test
  void cancelFullRebuild_withPermission_returnsNoContent() throws Exception {
    mockMvc
        .perform(
            delete("/api/v1/pipelines/1/steps/2/full-rebuild")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isNoContent());

    verify(pipelineService).setFullRebuildPending(1L, 2L, false);
  }

  /** 증분 플레이스홀더가 없는 스텝에 예약을 걸면 서비스가 {@link IllegalArgumentException}(400)을 던진다. */
  @Test
  void reserveFullRebuild_nonIncrementalStep_returnsBadRequest() throws Exception {
    org.mockito.Mockito.doThrow(
            new IllegalArgumentException("{{last_run_at}} 을 쓰는 SQL 스텝만 전체 재생성을 예약할 수 있습니다."))
        .when(pipelineService)
        .setFullRebuildPending(1L, 2L, true);

    mockMvc
        .perform(
            post("/api/v1/pipelines/1/steps/2/full-rebuild")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest());
  }

  @Test
  void reserveFullRebuild_withoutAuth_returnsUnauthorized() throws Exception {
    mockMvc
        .perform(post("/api/v1/pipelines/1/steps/2/full-rebuild"))
        .andExpect(status().isUnauthorized());
  }

  /**
   * 증분 필드(Task 7)의 JSON 계약 — Task 8 웹 UI가 이 필드명·형태에 그대로 의존한다. {@code lastRunAt} 이 ISO-8601 오프셋 문자열로
   * 직렬화되는지(에포크 숫자가 아닌지)까지 함께 확인한다.
   */
  @Test
  void getPipelineById_includesIncrementalFields() throws Exception {
    PipelineStepResponse step =
        new PipelineStepResponse(
            10L,
            "stepA",
            "설명",
            "SQL",
            "SELECT code FROM data.src WHERE _updated_at >= {{last_run_at}}",
            5L,
            "out",
            List.of(),
            List.of(),
            0,
            "MERGE",
            null,
            null,
            null,
            null,
            java.time.OffsetDateTime.parse("2026-09-19T01:02:03Z"),
            true,
            List.of("경고 문구"),
            PipelineStepResponse.FULL_REBUILD_MODE_REBUILD_OUTPUT);
    PipelineDetailResponse detail =
        new PipelineDetailResponse(
            1L,
            "ETL Daily",
            "Daily ETL run",
            true,
            "testuser",
            List.of(step),
            LocalDateTime.now(),
            LocalDateTime.now(),
            "testuser");

    when(pipelineService.getPipelineById(1L)).thenReturn(detail);

    mockMvc
        .perform(get("/api/v1/pipelines/1").header("Authorization", "Bearer test-token"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.steps[0].lastRunAt").value("2026-09-19T01:02:03Z"))
        .andExpect(jsonPath("$.steps[0].fullRebuildPending").value(true))
        .andExpect(jsonPath("$.steps[0].warnings[0]").value("경고 문구"))
        .andExpect(jsonPath("$.steps[0].fullRebuildMode").value("REBUILD_OUTPUT"));
  }

  // ------------------------------------------------------------------ //
  // 실행 취소(WD-153)
  // ------------------------------------------------------------------ //

  /** 실행 중 실행 취소 요청은 202 Accepted 와 접수 상태(RUNNING — 다음 체크포인트에서 멈춤)를 돌려준다. */
  @Test
  void cancelExecution_running_returnsAccepted() throws Exception {
    LocalDateTime at = LocalDateTime.of(2026, 10, 22, 1, 2, 3);
    when(pipelineService.cancelExecution(1L, 42L, 1L))
        .thenReturn(new CancelExecutionResponse(42L, "RUNNING", at));

    mockMvc
        .perform(
            post("/api/v1/pipelines/1/executions/42/cancel")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isAccepted())
        .andExpect(jsonPath("$.executionId").value(42))
        .andExpect(jsonPath("$.status").value("RUNNING"))
        .andExpect(jsonPath("$.cancelRequestedAt").exists());
  }

  /** 이미 끝난 실행 취소는 409 와 사용자 문구. */
  @Test
  void cancelExecution_finished_returnsConflict() throws Exception {
    when(pipelineService.cancelExecution(1L, 43L, 1L))
        .thenThrow(new com.smartfirehub.pipeline.exception.ExecutionAlreadyFinishedException());

    mockMvc
        .perform(
            post("/api/v1/pipelines/1/executions/43/cancel")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이미 끝난 실행은 취소할 수 없습니다"));
  }

  /** 실행 권한(pipeline:execute)이 없으면 403 — 취소는 실행과 같은 권한이다. 서비스는 호출되지 않는다. */
  @Test
  void cancelExecution_withoutExecutePermission_returnsForbidden() throws Exception {
    when(jwtTokenProvider.parseAccessToken("reader-token"))
        .thenReturn(Optional.of(new JwtTokenProvider.AccessTokenPrincipal(2L, null, false)));
    when(permissionService.getUserPermissions(2L)).thenReturn(Set.of("pipeline:read"));

    mockMvc
        .perform(
            post("/api/v1/pipelines/1/executions/42/cancel")
                .header("Authorization", "Bearer reader-token"))
        .andExpect(status().isForbidden());
    org.mockito.Mockito.verify(pipelineService, org.mockito.Mockito.never())
        .cancelExecution(anyLong(), anyLong(), anyLong());
  }

  /** 없는(다른 테넌트·다른 파이프라인 포함) 실행은 404. */
  @Test
  void cancelExecution_notFound_returns404() throws Exception {
    when(pipelineService.cancelExecution(1L, 44L, 1L))
        .thenThrow(com.smartfirehub.pipeline.exception.PipelineNotFoundException.execution());

    mockMvc
        .perform(
            post("/api/v1/pipelines/1/executions/44/cancel")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound())
        // WD-226: 응답 message 는 토스트에 그대로 실리는 한국어 문구
        .andExpect(
            org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath("$.message")
                .value("실행 기록을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."));
  }

  @Test
  void getTriggerEvents_missingPipeline_returnsNotFound() throws Exception {
    // /trigger-events 도 /triggers/events 와 같이 없는 파이프라인이면 404 와 한국어 문구(WD-244).
    when(triggerService.getTriggerEvents(999999L, 20))
        .thenThrow(new com.smartfirehub.pipeline.exception.PipelineNotFoundException());

    mockMvc
        .perform(
            get("/api/v1/pipelines/999999/trigger-events")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.message").value("파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."));
  }

  @Test
  void getTriggerEvents_limitOutOfRange_returnsKoreanBadRequest() throws Exception {
    when(triggerService.getTriggerEvents(1L, 100000))
        .thenThrow(new IllegalArgumentException("limit 은 1~200 사이여야 합니다."));

    mockMvc
        .perform(
            get("/api/v1/pipelines/1/trigger-events")
                .param("limit", "100000")
                .header("Authorization", "Bearer test-token"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.message").value("limit 은 1~200 사이여야 합니다."));
  }

  // ── WD-520: 파이프라인 설명 길이 상한 ────────────────────────────────────────
  // 서비스 목은 기본값을 돌려준다 — 여기서는 검증 통과 여부(상태 코드)만 본다.

  /** 설명 상한 초과 400 응답의 한국어 사유. */
  private static final String PIPELINE_DESCRIPTION_TOO_LONG = "파이프라인 설명은 최대 2,000자까지 입력할 수 있습니다.";

  /** WD-520: 생성 — 설명이 정확히 2,000자면 201, 2,001자면 400 + 한국어 사유로 서비스까지 가지 않는다. */
  @Test
  void createPipeline_descriptionLimit_atLimitCreated_overLimit400() throws Exception {
    CreatePipelineRequest over =
        new CreatePipelineRequest("p", "가".repeat(DescriptionLimits.MAX_LENGTH + 1), List.of());
    mockMvc
        .perform(
            post("/api/v1/pipelines")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value(PIPELINE_DESCRIPTION_TOO_LONG));
    verify(pipelineService, never()).createPipeline(any(), anyLong());

    CreatePipelineRequest atLimit =
        new CreatePipelineRequest("p", "가".repeat(DescriptionLimits.MAX_LENGTH), List.of());
    mockMvc
        .perform(
            post("/api/v1/pipelines")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(atLimit)))
        .andExpect(status().isCreated());
  }

  /** WD-1624: 수정 — 이름 101자면 400, 100자면 200. */
  @Test
  void updatePipeline_nameLimit_overLimit400_atLimitOk() throws Exception {
    UpdatePipelineRequest over = new UpdatePipelineRequest("가".repeat(101), "d", true, List.of());
    mockMvc
        .perform(
            put("/api/v1/pipelines/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("파이프라인 이름은 100자 이내여야 합니다"));
    verify(pipelineService, never()).updatePipeline(anyLong(), any(), anyLong());

    UpdatePipelineRequest ok = new UpdatePipelineRequest("가".repeat(100), "d", true, List.of());
    mockMvc
        .perform(
            put("/api/v1/pipelines/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(ok)))
        .andExpect(status().isOk());
  }

  /** WD-2072: 만들기 — 보이는 글자가 없는 이름(폭 없는 문자·NBSP·한글 채움 문자)은 빈 이름과 같은 문구로 400, 서비스는 부르지 않는다. */
  @ParameterizedTest
  @ValueSource(strings = {"\u200b", "\u200b\u200b", "\u00a0", "\u3164"})
  void createPipeline_invisibleName_returns400(String name) throws Exception {
    mockMvc
        .perform(
            post("/api/v1/pipelines")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreatePipelineRequest(name, "d", List.of()))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("필수 입력값입니다."));
    verify(pipelineService, never()).createPipeline(any(), anyLong());
  }

  /** WD-2072: 수정 — 만들기와 같은 판정·문구로 거절한다. */
  @ParameterizedTest
  @ValueSource(strings = {"\u200b", "\u200b\u200b", "\u00a0", "\u3164"})
  void updatePipeline_invisibleName_returns400(String name) throws Exception {
    mockMvc
        .perform(
            put("/api/v1/pipelines/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new UpdatePipelineRequest(name, "d", true, List.of()))))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.name").value("필수 입력값입니다."));
    verify(pipelineService, never()).updatePipeline(anyLong(), any(), anyLong());
  }

  /** WD-2072: 글자와 섞인 폭 없는 문자는 그대로 통과한다. */
  @Test
  void createPipeline_nameWithTextAndZeroWidth_created() throws Exception {
    mockMvc
        .perform(
            post("/api/v1/pipelines")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    objectMapper.writeValueAsString(
                        new CreatePipelineRequest("집계\u200b", "d", List.of()))))
        .andExpect(status().isCreated());
    // 검증만 하고 값은 바꾸지 않는다 — 서비스가 입력 그대로를 받는다
    verify(pipelineService)
        .createPipeline(argThat(r -> "집계\u200b".equals(r.name())), anyLong());
  }

  /** WD-520: 수정 — 2,001자는 400, 2,000자와 빈 설명(null)은 200. */
  @Test
  void updatePipeline_descriptionLimit_atLimitOk_overLimit400_nullOk() throws Exception {
    UpdatePipelineRequest over =
        new UpdatePipelineRequest(
            "p", "가".repeat(DescriptionLimits.MAX_LENGTH + 1), true, List.of());
    mockMvc
        .perform(
            put("/api/v1/pipelines/1")
                .header("Authorization", "Bearer test-token")
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(over)))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.description").value(PIPELINE_DESCRIPTION_TOO_LONG));
    verify(pipelineService, never()).updatePipeline(anyLong(), any(), anyLong());

    for (String description : new String[] {"가".repeat(DescriptionLimits.MAX_LENGTH), null}) {
      UpdatePipelineRequest ok = new UpdatePipelineRequest("p", description, true, List.of());
      mockMvc
          .perform(
              put("/api/v1/pipelines/1")
                  .header("Authorization", "Bearer test-token")
                  .contentType(MediaType.APPLICATION_JSON)
                  .content(objectMapper.writeValueAsString(ok)))
          .andExpect(status().isOk());
    }
  }
}
