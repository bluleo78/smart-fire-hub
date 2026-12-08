package com.smartfirehub.proactive.controller;

import com.smartfirehub.global.dto.CronPreviewResponse;
import com.smartfirehub.global.json.JsonConversions;
import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.global.util.ContentDispositions;
import com.smartfirehub.global.util.CronPreview;
import com.smartfirehub.proactive.dto.CreateProactiveJobRequest;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionResponse;
import com.smartfirehub.proactive.dto.ProactiveJobExecutionSummaryResponse;
import com.smartfirehub.proactive.dto.ProactiveJobResponse;
import com.smartfirehub.proactive.dto.ProactiveResult;
import com.smartfirehub.proactive.dto.RecipientResponse;
import com.smartfirehub.proactive.dto.UpdateProactiveJobRequest;
import com.smartfirehub.proactive.dto.UpdateProactiveJobResponse;
import com.smartfirehub.proactive.exception.ProactiveJobException;
import com.smartfirehub.proactive.exception.ProactiveJobNotFoundException;
import com.smartfirehub.proactive.repository.AnomalyEventRepository;
import com.smartfirehub.proactive.service.PdfExportService;
import com.smartfirehub.proactive.service.ProactiveJobService;
import com.smartfirehub.proactive.util.ProactiveConfigParser;
import jakarta.validation.Valid;
import java.time.Instant;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;

@RestController
@RequestMapping("/api/v1/proactive/jobs")
@RequiredArgsConstructor
public class ProactiveJobController {

  // 실행 리포트 조회 오류 문구 — 본문 없는 400/404 대신 원인을 알린다 (WD-1088)
  private static final String MSG_NOT_COMPLETED = "완료된 실행만 리포트를 열거나 내려받을 수 있습니다.";
  private static final String MSG_NO_RESULT = "이 실행에는 리포트 결과가 없습니다.";
  private static final String MSG_HTML_REPORT_MISSING = "이 실행에는 HTML 리포트가 없습니다.";

  private final ProactiveJobService proactiveJobService;
  private final PdfExportService pdfExportService;
  private final ObjectMapper objectMapper;

  @GetMapping
  @RequirePermission("proactive:read")
  public ResponseEntity<List<ProactiveJobResponse>> getJobs(Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(proactiveJobService.getJobs(userId));
  }

  /**
   * 스마트 작업 편집 창 「다음 실행」 미리보기 (WD-391).
   *
   * <p>스케줄러와 같은 서머타임 규칙({@link com.smartfirehub.global.util.DstAwareCron})으로 서버가 계산한다 — 웹이 따로 계산하던
   * 때는 전환일에 화면과 실제 실행이 달랐다. 계산은 파이프라인 트리거 미리보기({@code GET /api/v1/triggers/cron-preview})와 같고, 권한만
   * 스마트 작업 조회 권한이다.
   */
  @GetMapping("/cron-preview")
  @RequirePermission("proactive:read")
  public ResponseEntity<CronPreviewResponse> previewCron(
      @RequestParam String cron,
      @RequestParam(required = false) String timezone,
      @RequestParam(defaultValue = "" + CronPreview.DEFAULT_COUNT) int count) {
    return ResponseEntity.ok(CronPreview.preview(cron, timezone, count, Instant.now()));
  }

  @GetMapping("/{id}")
  @RequirePermission("proactive:read")
  public ResponseEntity<ProactiveJobResponse> getJob(
      @PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(proactiveJobService.getJob(id, userId));
  }

  @PostMapping
  @RequirePermission("proactive:write")
  public ResponseEntity<ProactiveJobResponse> createJob(
      @Valid @RequestBody CreateProactiveJobRequest request, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    ProactiveConfigParser.validateChannelTypes(
        ProactiveConfigParser.getChannelTypes(request.config()));
    ProactiveConfigParser.parseChannels(request.config()).stream()
        .flatMap(ch -> ch.recipientEmails().stream())
        .forEach(ProactiveConfigParser::validateEmail);
    ProactiveJobResponse response = proactiveJobService.createJob(request, userId);
    return ResponseEntity.status(HttpStatus.CREATED).body(response);
  }

  /**
   * 작업 수정. 요청 본문을 {@code @Valid} 로 검증한다(WD-425) — 예전에는 검증 없이 받아 이름·프롬프트·config 상한과 {@code
   * triggerType} 형식 검사가 수정 경로에서는 돌지 않았다.
   */
  @PutMapping("/{id}")
  @RequirePermission("proactive:write")
  public ResponseEntity<UpdateProactiveJobResponse> updateJob(
      @PathVariable Long id,
      @Valid @RequestBody UpdateProactiveJobRequest request,
      Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    if (request.config() != null) {
      ProactiveConfigParser.validateChannelTypes(
          ProactiveConfigParser.getChannelTypes(request.config()));
      ProactiveConfigParser.parseChannels(request.config()).stream()
          .flatMap(ch -> ch.recipientEmails().stream())
          .forEach(ProactiveConfigParser::validateEmail);
    }
    // 새 수정 시각을 돌려준다 — 웹이 다음 저장의 낙관적 잠금 기준으로 쓴다(WD-364). 예전에는 204 였다.
    return ResponseEntity.ok(
        new UpdateProactiveJobResponse(proactiveJobService.updateJob(id, request, userId)));
  }

  /**
   * 내 작업 끄기(WD-192) — proactive:read 만으로 된다.
   *
   * <p>작성자가 쓰기 권한을 잃으면 작업은 「활성」인 채 실행 때마다 건너뛰는데(WD-166), 끄기가 PUT(쓰기 권한)에만 있으면 본인도 끌 수 없었다. PUT 의
   * 권한을 읽기로 낮추고 "끄기만 하는 요청"을 서비스에서 판별하는 대신 끄기 전용 엔드포인트를 둔다 — {@code @RequirePermission} 은 메서드 단위라,
   * PUT 을 낮추면 쓰기 권한 확인이 손으로 짠 판별 로직에 달리고 그 판별이 새 필드 하나를 놓치면 곧 권한 상승이 된다. 켜기는 여전히 PUT(쓰기 권한)으로만 한다.
   */
  @PostMapping("/{id}/disable")
  @RequirePermission("proactive:read")
  public ResponseEntity<Void> disableJob(@PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    proactiveJobService.disableOwnJob(id, userId);
    return ResponseEntity.noContent().build();
  }

  /**
   * 내 작업 삭제 — proactive:read 만으로 된다(WD-192). 쓰기 권한을 잃은 작성자도 자기 작업을 정리할 수 있어야 한다. 남의 작업·없는 작업은 서비스가
   * 404 로 막는다(WD-165).
   */
  @DeleteMapping("/{id}")
  @RequirePermission("proactive:read")
  public ResponseEntity<Void> deleteJob(@PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    proactiveJobService.deleteJob(id, userId);
    return ResponseEntity.noContent().build();
  }

  /**
   * Job을 즉시 실행한다. 이미 실행 중이면 ProactiveJobAlreadyRunningException → 409 Conflict(#149). 슬롯·제출은 {@link
   * ProactiveJobService#startRun} 참고(WD-778).
   */
  @PostMapping("/{id}/execute")
  @RequirePermission("proactive:write")
  public ResponseEntity<Void> executeJob(@PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    // 남의 작업·없는 작업은 슬롯을 잡기 전에 404 — 주인의 실행 이력·슬롯에 흔적을 남기지 않는다 (WD-164)
    proactiveJobService.requireOwnJob(id, userId);
    // 동기 호출이라 409 가 호출자에게 전파된다(#149, WD-778).
    proactiveJobService.startRun(id, userId, null);
    return ResponseEntity.accepted().build();
  }

  /**
   * 실행 이력 목록 — 리포트 본문(result.summary/sections 등)은 포함하지 않는 경량 뷰를 반환한다. 실행 건수가 많거나 리포트가 길면 본문 포함 시
   * 응답이 수만 자에 달해 MCP 도구 결과 토큰 한도를 초과하고, 이를 우회하려는 극단적 offset 순차 개별 조회(N+1)를 유발했다 (#604). 리포트 본문이
   * 필요하면 {@link #getExecution}(단건 상세)을 사용해야 한다.
   */
  @GetMapping("/{id}/executions")
  @RequirePermission("proactive:read")
  public ResponseEntity<List<ProactiveJobExecutionSummaryResponse>> getExecutions(
      @PathVariable Long id,
      @RequestParam(defaultValue = "20") int limit,
      @RequestParam(defaultValue = "0") int offset,
      Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(proactiveJobService.getExecutions(id, userId, limit, offset));
  }

  /** 단건 실행 조회 — 실행 상세 페이지에서 사용. jobId와 executionId의 소속 관계를 검증한 뒤 반환한다. */
  @GetMapping("/{jobId}/executions/{executionId}")
  @RequirePermission("proactive:read")
  public ResponseEntity<ProactiveJobExecutionResponse> getExecution(
      @PathVariable Long jobId, @PathVariable Long executionId, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    // Job 소유권 검증
    proactiveJobService.getJob(jobId, userId);
    ProactiveJobExecutionResponse execution = requireExecutionOfJob(jobId, executionId);
    // 리포트 등급 > 작성자의 현재 등급이면 403(WD-198). 소속 검증 뒤에 둔다 — 남의 실행 id 로 등급 존재를 떠보지 못하게.
    proactiveJobService.requireReportViewable(execution, userId);
    return ResponseEntity.ok(execution);
  }

  @GetMapping("/{jobId}/executions/{executionId}/pdf")
  @RequirePermission("proactive:read")
  public ResponseEntity<byte[]> downloadExecutionPdf(
      @PathVariable Long jobId, @PathVariable Long executionId, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    ProactiveJobResponse job = proactiveJobService.getJob(jobId, userId);
    // PDF 는 내려받기라 열람 판정에 더해 리포트 등급의 내보내기 정책도 본다(WD-198)
    ProactiveJobExecutionResponse execution =
        getValidatedExecution(jobId, executionId, userId, true);
    ProactiveResult result =
        JsonConversions.convertValue(objectMapper, execution.result(), ProactiveResult.class);

    // 머리 시각은 실행 완료 시각을 작업 시간대로 — 받을 때마다 바뀌지 않는다(WD-344)
    byte[] pdfBytes =
        pdfExportService.generatePdf(result, job.name(), execution.completedAt(), job.timezone());

    HttpHeaders headers = new HttpHeaders();
    headers.setContentType(MediaType.APPLICATION_PDF);
    // 내보내기 계열과 같은 규칙(ASCII 대체 filename + RFC 5987 filename*) — filename* 를 모르는 클라이언트도 이름을
    // 받는다(WD-249)
    headers.set(
        HttpHeaders.CONTENT_DISPOSITION,
        ContentDispositions.attachment(result.effectiveTitle(job.name()) + ".pdf"));

    return ResponseEntity.ok().headers(headers).body(pdfBytes);
  }

  /**
   * 실행 결과의 HTML 리포트를 반환한다. 프론트엔드 ReportViewerPage에서 DOMPurify를 거쳐 렌더링에 사용한다. 오류는 원인 문구가 든
   * ErrorResponse 다(WD-1088) — 작업·실행 짝 불일치·htmlContent 없음 404, 리포트 등급 403, 완료 아님·결과 없음 400.
   */
  @GetMapping("/{jobId}/executions/{executionId}/html")
  @RequirePermission("proactive:read")
  public ResponseEntity<String> getExecutionHtml(
      @PathVariable Long jobId, @PathVariable Long executionId, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    proactiveJobService.getJob(jobId, userId);
    ProactiveJobExecutionResponse execution =
        getValidatedExecution(jobId, executionId, userId, false);
    ProactiveResult result =
        JsonConversions.convertValue(objectMapper, execution.result(), ProactiveResult.class);

    // 본문 없는 404 대신 원인이 든 한국어 메시지로 응답한다 (WD-1088)
    if (result.htmlContent() == null || result.htmlContent().isBlank()) {
      throw new ProactiveJobNotFoundException(MSG_HTML_REPORT_MISSING);
    }

    return ResponseEntity.ok()
        .contentType(new MediaType("text", "html", java.nio.charset.StandardCharsets.UTF_8))
        .body(result.htmlContent());
  }

  /**
   * 소속·열람(또는 내보내기) 권한·완료 여부를 확인한 실행. 순서는 짝 불일치(404) → 등급 판정(403) → 완료 아님(400) → 결과 없음(400) 이다. 짝
   * 불일치를 먼저 보아 남의 실행 id 로 등급 존재를 떠보지 못하게 한다(WD-198, WD-1088).
   */
  private ProactiveJobExecutionResponse getValidatedExecution(
      Long jobId, Long executionId, Long userId, boolean export) {
    ProactiveJobExecutionResponse execution = requireExecutionOfJob(jobId, executionId);
    if (export) {
      proactiveJobService.requireReportExportable(execution, userId);
    } else {
      proactiveJobService.requireReportViewable(execution, userId);
    }
    if (!"COMPLETED".equals(execution.status())) {
      throw new ProactiveJobException(MSG_NOT_COMPLETED);
    }
    if (execution.result() == null) {
      throw new ProactiveJobException(MSG_NO_RESULT);
    }
    return execution;
  }

  /**
   * 실행을 읽고 그 작업에 속하는지 본다. 없는 id·다른 작업의 id 모두 같은 404 「실행을 찾을 수 없습니다.」 — 상태·문구가 갈리면 남의 작업에 그 id 가 있는지
   * 떠볼 수 있다(WD-1088). 등급 판정보다 먼저 불러야 한다(WD-198).
   */
  private ProactiveJobExecutionResponse requireExecutionOfJob(Long jobId, Long executionId) {
    ProactiveJobExecutionResponse execution = proactiveJobService.getExecution(executionId);
    if (!jobId.equals(execution.jobId())) {
      throw new ProactiveJobNotFoundException(ProactiveJobService.EXECUTION_NOT_FOUND_MESSAGE);
    }
    return execution;
  }

  /**
   * 특정 작업의 이상 탐지 이벤트 이력을 조회한다. 최근 순으로 limit 건을 반환하며, 기본값은 20건이다.
   *
   * <p>소유권 검증: 호출자가 해당 Job의 소유자가 아니면 getJob()이 ProactiveJobNotFoundException을 던져 404로 응답된다 (#150).
   * 이를 통해 다른 사용자의 이상 탐지 이벤트(metric 이름·값·편차) 무단 열람을 차단한다.
   *
   * @param id proactive_job ID
   * @param limit 최대 반환 건수 (기본값: 20)
   * @return 이상 탐지 이벤트 목록
   */
  @GetMapping("/{id}/anomaly-events")
  @RequirePermission("proactive:read")
  public ResponseEntity<List<AnomalyEventRepository.AnomalyEventRecord>> getAnomalyEvents(
      @PathVariable Long id,
      @RequestParam(defaultValue = "20") int limit,
      Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    // Job 소유권 검증 — 미소유자 호출은 여기서 404 (#150)
    proactiveJobService.getJob(id, userId);
    return ResponseEntity.ok(proactiveJobService.getAnomalyEvents(id, limit));
  }

  /**
   * 알림 수신자 검색/조회.
   *
   * <p>{@code userIds}가 주어지면 검색어와 무관하게 해당 ID들의 사용자 정보를 그대로 반환한다 (#555) — UserCombobox가 이미 저장된
   * {@code selectedUserIds}를 마운트 시점에 하이드레이션할 때 사용. {@code userIds}가 없으면 기존처럼 {@code search} 기반 검색
   * 결과를 반환한다.
   *
   * <p>WD-1310: 멤버 이름·이메일은 user:read 데이터인데 소비처(작업 편집 폼의 수신자 편집)가 쓰기 권한자 전용이라, 읽기 전용
   * 사용자가 테넌트 멤버를 열람하지 못하도록 그 기준인 proactive:write 로 좁혔다.
   */
  @GetMapping("/recipients")
  @RequirePermission("proactive:write")
  public ResponseEntity<List<RecipientResponse>> searchRecipients(
      @RequestParam(required = false, defaultValue = "") String search,
      @RequestParam(required = false) List<Long> userIds) {
    return ResponseEntity.ok(proactiveJobService.searchRecipients(search, userIds));
  }
}
