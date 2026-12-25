package com.smartfirehub.analytics.controller;

import com.smartfirehub.analytics.dto.AnalyticsQueryRequest;
import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.analytics.dto.CreateSavedQueryRequest;
import com.smartfirehub.analytics.dto.DeleteImpactResponse;
import com.smartfirehub.analytics.dto.ExportCheckRequest;
import com.smartfirehub.analytics.dto.ExportCheckResponse;
import com.smartfirehub.analytics.dto.QueryRunExportRequest;
import com.smartfirehub.analytics.dto.SavedQueryListResponse;
import com.smartfirehub.analytics.dto.SavedQueryResponse;
import com.smartfirehub.analytics.dto.SchemaInfoResponse;
import com.smartfirehub.analytics.dto.UpdateSavedQueryRequest;
import com.smartfirehub.analytics.service.AnalyticsQueryExecutionService;
import com.smartfirehub.analytics.service.AnalyticsQueryRunRegistry;
import com.smartfirehub.analytics.service.QueryResultExportService;
import com.smartfirehub.analytics.service.SavedQueryService;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.global.util.ContentDispositions;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

@RestController
@RequestMapping("/api/v1/analytics/queries")
@RequiredArgsConstructor
public class SavedQueryController {

  private final SavedQueryService savedQueryService;
  private final AnalyticsQueryExecutionService executionService;
  private final GuardedSqlExecutor guardedSqlExecutor;
  private final ClearanceResolver clearanceResolver;
  private final DatasetAccessGuard datasetAccessGuard;

  /** 실행 기록 id 기반 쿼리 결과 내보내기(스펙 §4.4). */
  private final QueryResultExportService queryResultExportService;

  /** AI 대행 호출 판별 — 웹에는 원문 맵(exactValues)을, AI 에는 깎이는 칸을 글자로 준다(WD-105·WD-1972). */
  private final AiCallContext aiCallContext;

  /** 저장 쿼리 실행 취소 등록부(WD-1245) — 실행 키 헤더가 있는 실행을 등록해 취소 요청이 끊을 수 있게 한다. */
  private final AnalyticsQueryRunRegistry runRegistry;

  @GetMapping
  @RequirePermission("analytics:read")
  public ResponseEntity<PageResponse<SavedQueryListResponse>> listQueries(
      @RequestParam(required = false) String search,
      @RequestParam(required = false) String folder,
      @RequestParam(required = false) Boolean sharedOnly,
      // 「내 …」 탭 전용 — 내가 만든 항목만(남의 공유 항목 제외, WD-328). 없으면 기존처럼 내 것 + 공유된 것
      @RequestParam(required = false) Boolean mineOnly,
      @RequestParam(defaultValue = "0") int page,
      @RequestParam(defaultValue = "20") int size,
      Authentication authentication) {
    page = Math.max(0, page);
    size = Math.max(1, Math.min(size, 100));
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(
        savedQueryService.list(search, folder, sharedOnly, mineOnly, userId, page, size));
  }

  @PostMapping
  @RequirePermission("analytics:write")
  public ResponseEntity<SavedQueryResponse> createQuery(
      @Valid @RequestBody CreateSavedQueryRequest request, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    SavedQueryResponse created = savedQueryService.create(request, userId);
    return ResponseEntity.status(HttpStatus.CREATED).body(created);
  }

  @GetMapping("/schema")
  @RequirePermission("analytics:read")
  public ResponseEntity<SchemaInfoResponse> getSchema(
      @RequestParam(required = false) List<Long> datasetIds) {
    // datasetIds 미지정 시 null 위임 → 서비스 BC 분기로 전체 스키마 반환.
    // 지정 시 (?datasetIds=11 / ?datasetIds=11,7) 해당 데이터셋만 필터링 — ai-agent 응답 크기 절감.
    // 스키마 목록도 열람 가능한 데이터셋만(스펙 §4.2 3행).
    // 가시성은 값으로 넘기고 SQL 로 옮기는 일은 리포지토리 구현이 한다(스펙 D3 — PG 렌더 문자열을 넘기면 Tibero 에서 깨진다).
    DatasetVisibility visibility = datasetAccessGuard.visibility(clearanceResolver.current());
    return ResponseEntity.ok(executionService.getSchemaInfo(datasetIds, visibility));
  }

  @GetMapping("/folders")
  @RequirePermission("analytics:read")
  public ResponseEntity<List<String>> getFolders(
      // 목록과 같은 탭 범위(WD-328) — 없으면 기존처럼 내 쿼리 + 공유 쿼리의 폴더
      @RequestParam(required = false) Boolean sharedOnly,
      @RequestParam(required = false) Boolean mineOnly,
      Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(savedQueryService.getFolders(sharedOnly, mineOnly, userId));
  }

  @PostMapping("/execute")
  @RequirePermission("analytics:read")
  public ResponseEntity<AnalyticsQueryResponse> executeAdHoc(
      @Valid @RequestBody AnalyticsQueryRequest request) {
    int maxRows = request.maxRows() != null ? request.maxRows() : 1000;
    Clearance c = clearanceResolver.current();
    // Web UI 애드혹 쿼리는 항상 readOnly=true 강제 — DELETE/UPDATE 허용 금지 (#66)
    // 보안 등급(S2): 실행자 자격으로 참조 데이터셋을 판정한다. 응답에는 조회자 기준 exportAllowed 가 실린다.
    AnalyticsQueryResponse r = guardedSqlExecutor.executeAnalytics(c, request.sql(), maxRows, true);
    // 성공한 사용자 SELECT 만 실행 기록을 남긴다 — 내보내기는 이 id 로 서버가 다시 판정·실행한다(스펙 §4.4). AI 대행은 남기지 않는다.
    r = queryResultExportService.attachRun(c, request.sql(), maxRows, r);
    // 깎이는 NUMERIC·BIGINT 칸 보존 — 웹은 exactValues, AI 대행은 rows 안 글자(WD-105·WD-1972).
    return ResponseEntity.ok(forCaller(r));
  }

  /**
   * 쿼리 결과 내보내기 — 실행 기록 id 기반 서버 재판정·재실행(스펙 §4.4). 클라이언트 rows 는 받지 않는다. 남의 id·없는 id·만료는 같은 404
   * QUERY_RUN_NOT_FOUND.
   */
  @PostMapping("/runs/{runId}/export")
  @RequirePermission("data:export")
  public ResponseEntity<StreamingResponseBody> exportRun(
      @PathVariable UUID runId, @Valid @RequestBody QueryRunExportRequest request) {
    QueryResultExportService.ExportFile f =
        queryResultExportService.export(runId, request.format(), clearanceResolver.current());
    // DataExportController 와 같은 파일 이름 규칙(안전 문자 + RFC 5987 인코딩 이름).
    return ResponseEntity.ok()
        .header("Content-Type", f.contentType())
        .header("Content-Disposition", ContentDispositions.attachment(f.filename()))
        .body(f.body());
  }

  /**
   * 화면 표시 데이터(AI 표 위젯)의 내보내기 가능 여부 — 위젯이 다운로드를 보일지 묻는다(UI 수준 차단, 설계 결정 7). 숨김·파싱 실패·정책 위반은 모두
   * false(구분 불가 — 존재 오라클이 되지 않게). 판정만 하고 실행·감사하지 않는다(값 판정, 설계 결정 3).
   */
  @PostMapping("/export-check")
  @RequirePermission("analytics:read")
  public ResponseEntity<ExportCheckResponse> exportCheck(
      @Valid @RequestBody ExportCheckRequest request) {
    Clearance c = clearanceResolver.current();
    boolean allowed;
    try {
      // 애널리틱스 판정 토큰의 "정책 AND data:export 권한" 규칙을 그대로 쓴다 — 정규화·파싱 실패 토큰은 false, 판정은 값이라 감사하지 않는다.
      allowed = guardedSqlExecutor.judgeAnalytics(c, request.sql()).exportAllowedFor();
    } catch (RuntimeException e) {
      // 정규화·파싱 실패도 false — 실패 사유를 돌려주면 숨김과 구분되는 신호가 된다.
      allowed = false;
    }
    return ResponseEntity.ok(new ExportCheckResponse(allowed));
  }

  @GetMapping("/{id}")
  @RequirePermission("analytics:read")
  public ResponseEntity<SavedQueryResponse> getQuery(
      @PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(savedQueryService.getById(id, userId));
  }

  @PutMapping("/{id}")
  @RequirePermission("analytics:write")
  public ResponseEntity<SavedQueryResponse> updateQuery(
      @PathVariable Long id,
      @Valid @RequestBody UpdateSavedQueryRequest request,
      Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(savedQueryService.update(id, request, userId));
  }

  @DeleteMapping("/{id}")
  @RequirePermission("analytics:write")
  public ResponseEntity<Void> deleteQuery(@PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    savedQueryService.delete(id, userId);
    return ResponseEntity.noContent().build();
  }

  /**
   * 삭제 영향 범위(WD-86) — 이 쿼리를 지우면 CASCADE 로 함께 사라지는 차트·대시보드 위젯. 삭제 확인 창이 연다. 삭제의 사전 조회라 삭제와 같은
   * 권한(analytics:write)·소유자 관문을 쓴다.
   */
  @GetMapping("/{id}/delete-impact")
  @RequirePermission("analytics:write")
  public ResponseEntity<DeleteImpactResponse> getDeleteImpact(
      @PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    return ResponseEntity.ok(savedQueryService.getDeleteImpact(id, userId));
  }

  @PostMapping("/{id}/execute")
  @RequirePermission("analytics:read")
  public ResponseEntity<AnalyticsQueryResponse> executeSavedQuery(
      @PathVariable Long id,
      @RequestBody(required = false) AnalyticsQueryRequest request,
      // 취소용 실행 키(WD-1245) — 없거나 UUID 가 아니면 무시하고 이전처럼 실행한다(취소 불가일 뿐 실행은 막지 않는다).
      @RequestHeader(value = "X-Query-Run-Key", required = false) String runKey,
      Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    int maxRows = request != null && request.maxRows() != null ? request.maxRows() : 1000;
    UUID key = parseRunKey(runKey);
    // 구간을 서비스 호출 밖에서 감싸 닫힘(종료 신호)이 허가 반납·트랜잭션 종료 뒤에 일어나게 한다. 키가 없으면 빈 구간(취소 불가).
    AnalyticsQueryRunRegistry.Scope scope = key != null ? runRegistry.open(userId, key) : () -> {};
    try (scope) {
      return executeSavedQueryInternal(id, maxRows, userId);
    }
  }

  /** 실행 키 헤더를 UUID 로 읽는다 — 없거나 형식이 틀리면 null. */
  private static UUID parseRunKey(String runKey) {
    if (runKey == null || runKey.isBlank()) {
      return null;
    }
    try {
      return UUID.fromString(runKey.trim());
    } catch (IllegalArgumentException e) {
      return null;
    }
  }

  /**
   * 실행 중인 저장 쿼리 실행을 취소한다(WD-1245). 다른 사용자의 키나 모르는 키여도 항상 204 — 키 존재 여부를 알려 주지 않는다. 실행이 끝나 허가가 돌아올
   * 때까지(최대 수 초) 기다렸다 응답한다.
   */
  @PostMapping("/runs/{runKey}/cancel")
  @RequirePermission("analytics:read")
  public ResponseEntity<Void> cancelRun(@PathVariable UUID runKey, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    runRegistry.cancel(userId, runKey);
    return ResponseEntity.noContent().build();
  }

  private ResponseEntity<AnalyticsQueryResponse> executeSavedQueryInternal(
      Long id, int maxRows, Long userId) {
    // #178 analytics:read 권한만 요구하는 엔드포인트이므로 클라이언트 readOnly 값을 무시하고
    // 항상 readOnly=true 강제 — INSERT/UPDATE/DELETE 등 쓰기 SQL 우회 차단.
    // 저장 쿼리 실행 결과도 쿼리 편집기 결과 표로 넘어가므로(QueryListPage → location.state) 같은 원문을 싣는다(WD-105). AI 대행은
    // 글자로(WD-1972).
    return ResponseEntity.ok(forCaller(savedQueryService.executeById(id, maxRows, true, userId)));
  }

  /**
   * 호출자에 맞춰 큰 수를 보존한다(WD-105·WD-1972). 웹에는 브라우저 double 로 깎이는 NUMERIC·BIGINT 칸만 원문을 exactValues 로 싣고
   * rows 는 숫자 그대로 둔다.
   *
   * <p>AI 대행 호출(ai-agent MCP 도구)은 같은 엔드포인트를 쓴다. ai-agent 는 JSON 숫자를 읽는 순간 값이 깎이고, 토큰 한도에 맞춰 rows 만
   * 잘라 내 LLM 에 넘긴다. 원문 맵을 따로 실으면 토큰이 늘고 잘린 rows 와 행 인덱스가 어긋나므로, 깎이는 칸만 rows 안에서 글자로 준다.
   */
  private AnalyticsQueryResponse forCaller(AnalyticsQueryResponse r) {
    return aiCallContext.current().isPresent() ? r.withLossyAsText() : r.withExactValues();
  }

  @PostMapping("/{id}/clone")
  @RequirePermission("analytics:write")
  public ResponseEntity<SavedQueryResponse> cloneQuery(
      @PathVariable Long id, Authentication authentication) {
    Long userId = (Long) authentication.getPrincipal();
    SavedQueryResponse cloned = savedQueryService.clone(id, userId);
    return ResponseEntity.status(HttpStatus.CREATED).body(cloned);
  }
}
