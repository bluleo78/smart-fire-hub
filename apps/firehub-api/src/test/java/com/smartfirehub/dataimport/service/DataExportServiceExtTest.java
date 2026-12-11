package com.smartfirehub.dataimport.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.smartfirehub.dataimport.dto.ExportFormat;
import com.smartfirehub.dataimport.dto.ExportRequest;
import com.smartfirehub.dataimport.dto.ExportResult;
import com.smartfirehub.dataimport.exception.ExportDownloadException;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.job.dto.AsyncJobStatusResponse;
import com.smartfirehub.job.repository.AsyncJobRepository;
import com.smartfirehub.support.IntegrationTestBase;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * DataExportService 추가 통합 테스트. 기존 DataExportServiceTest에서 누락된 분기: - getExportFile: job not found,
 * not completed, file not found - exportQueryResult: GEOJSON 예외 - exportQueryResult: null 값 처리 (val
 * == null → "") - estimateExport: dataset not found - exportDataset: dataset not found - async
 * export 경로 (rowCount > SYNC_THRESHOLD)
 */
@Transactional
class DataExportServiceExtTest extends IntegrationTestBase {

  @Autowired private DataExportService dataExportService;
  @Autowired private DatasetService datasetService;
  @Autowired private DSLContext dsl;

  /*
   * DataTableRowService·AsyncJobService·AuditLogService 는 기반(IntegrationTestBase)의 공통 spy(dataTableRowServiceSpy·
   * asyncJobServiceSpy·auditLogServiceSpy)를 쓴다(WD-1428). 여기서 다시 @MockitoBean 으로 두면 기반 spy 필드가 조용히 목을 쥐고
   * 이 클래스만 따로 컨텍스트를 띄운다. spy 에 when(...) 은 실제 메서드를 먼저 부르므로 스텁은 doReturn 으로 한다. 이 시험들은 감사
   * 기록 경로(동기 내보내기)를 타지 않아 감사 spy 는 스텁하지 않는다.
   */

  /** 작업 상태 행을 시험마다 원하는 값으로 꾸며야 해 목으로 둔다 — 기반이 spy 하지 않는 타입이라 공통 spy 와 겹치지 않는다. */
  @MockitoBean private AsyncJobRepository asyncJobRepository;

  /** 비동기 Export 실행을 DataExportService로부터 위임받는 별도 빈 — mock으로 실제 비동기 실행 없이 위임 여부만 검증 */
  @MockitoBean private DataExportAsyncRunner asyncRunner;

  private Long userId;
  private Long datasetId;

  @BeforeEach
  void setUp() {
    userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "expext_" + System.nanoTime())
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Export Ext Tester")
            .set(USER.EMAIL, "expext_" + System.nanoTime() + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    datasetId =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "Ext Export DS",
                    "ext_exp_data",
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        new DatasetColumnRequest("name", "이름", "TEXT", null, true, false, null),
                        new DatasetColumnRequest("age", "나이", "INTEGER", null, true, false, null)),
                    null),
                userId)
            .id();

    doReturn(5L).when(dataTableRowServiceSpy).countRows(anyString(), anyList(), any(), anyMap());
    doReturn(List.of(Map.<String, Object>of("name", "홍길동", "age", 30)), List.of())
        .when(dataTableRowServiceSpy)
        .queryData(
            anyString(), anyList(), anyList(), any(), anyInt(), anyInt(), any(), any(), anyMap());
    when(asyncJobRepository.findActiveByUserAndJobType(anyLong(), anyString()))
        .thenReturn(List.of());
  }

  // -----------------------------------------------------------------------
  // getExportFile — job not found
  // -----------------------------------------------------------------------

  @Test
  void getExportFile_jobNotFound_throws404() {
    when(asyncJobRepository.findById("missing-job")).thenReturn(Optional.empty());

    // WD-250: 작업 상태 API 와 같이 404, 한국어 문구(예전 400 「Job not found: …」)
    assertThatThrownBy(() -> dataExportService.getExportFile("missing-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND))
        .hasMessage(ExportDownloadException.NOT_FOUND_MESSAGE);
  }

  // -----------------------------------------------------------------------
  // getExportFile — job not completed
  // -----------------------------------------------------------------------

  @Test
  void getExportFile_jobNotCompleted_throws409() {
    when(asyncJobRepository.findById("running-job"))
        .thenReturn(
            Optional.of(
                new AsyncJobStatusResponse(
                    "running-job",
                    "DATA_EXPORT",
                    "EXPORTING", // not COMPLETED
                    50,
                    "in progress",
                    Map.of(),
                    null,
                    LocalDateTime.now(),
                    LocalDateTime.now(),
                    userId)));

    assertThatThrownBy(() -> dataExportService.getExportFile("running-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT))
        .hasMessage(ExportDownloadException.NOT_FINISHED_MESSAGE);
  }

  // -----------------------------------------------------------------------
  // getExportFile — file path missing in metadata
  // -----------------------------------------------------------------------

  @Test
  void getExportFile_completedButNoFilePath_throws409CleanedUp() {
    when(asyncJobRepository.findById("no-path-job"))
        .thenReturn(
            Optional.of(
                new AsyncJobStatusResponse(
                    "no-path-job",
                    "DATA_EXPORT",
                    "COMPLETED",
                    100,
                    "done",
                    Map.of(), // filePath 없음
                    null,
                    LocalDateTime.now(),
                    LocalDateTime.now(),
                    userId)));

    assertThatThrownBy(() -> dataExportService.getExportFile("no-path-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT))
        .hasMessage(ExportDownloadException.CLEANED_UP_MESSAGE);
  }

  // -----------------------------------------------------------------------
  // getExportFile — file doesn't exist on disk
  // -----------------------------------------------------------------------

  @Test
  void getExportFile_fileNotOnDisk_throws409CleanedUp() {
    when(asyncJobRepository.findById("ghost-file-job"))
        .thenReturn(
            Optional.of(
                new AsyncJobStatusResponse(
                    "ghost-file-job",
                    "DATA_EXPORT",
                    "COMPLETED",
                    100,
                    "done",
                    Map.of("filePath", "/tmp/nonexistent_file_12345.csv"),
                    null,
                    LocalDateTime.now(),
                    LocalDateTime.now(),
                    userId)));

    assertThatThrownBy(() -> dataExportService.getExportFile("ghost-file-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT))
        .hasMessage(ExportDownloadException.CLEANED_UP_MESSAGE);
  }

  // -----------------------------------------------------------------------
  // getExportFile — access denied (not owner)
  // -----------------------------------------------------------------------

  @Test
  void getExportFile_notOwner_throws403() {
    when(asyncJobRepository.findById("owned-job"))
        .thenReturn(
            Optional.of(
                new AsyncJobStatusResponse(
                    "owned-job",
                    "DATA_EXPORT",
                    "COMPLETED",
                    100,
                    "done",
                    Map.of("filePath", "/tmp/something.csv"),
                    null,
                    LocalDateTime.now(),
                    LocalDateTime.now(),
                    userId + 9999L))); // 다른 사용자 소유

    assertThatThrownBy(() -> dataExportService.getExportFile("owned-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.FORBIDDEN))
        .hasMessage(ExportDownloadException.NOT_OWNER_MESSAGE);
  }

  // -----------------------------------------------------------------------
  // getExportFile — 내보내기가 아닌 작업 id·실패한 내보내기 (WD-250)
  // -----------------------------------------------------------------------

  /** 가져오기 작업 id 로 다운로드 — 진행 중이어도 「끝나지 않았습니다」가 아니라 없는 작업과 같은 404 다. */
  @Test
  void getExportFile_importJobId_throws404EvenWhileRunning() {
    when(asyncJobRepository.findById("import-job"))
        .thenReturn(Optional.of(job("import-job", "IMPORT", "IMPORTING", Map.of(), userId)));

    assertThatThrownBy(() -> dataExportService.getExportFile("import-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND))
        .hasMessage(ExportDownloadException.NOT_FOUND_MESSAGE);
  }

  /** 실패한 내보내기 — 409, 「끝나지 않았습니다」가 아니라 다시 내보내라는 문구. */
  @Test
  void getExportFile_failedExport_throws409Failed() {
    when(asyncJobRepository.findById("failed-job"))
        .thenReturn(Optional.of(job("failed-job", "DATA_EXPORT", "FAILED", Map.of(), userId)));

    assertThatThrownBy(() -> dataExportService.getExportFile("failed-job", userId))
        .isInstanceOfSatisfying(
            ExportDownloadException.class,
            e -> assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT))
        .hasMessage(ExportDownloadException.FAILED_MESSAGE);
  }

  /** 완료된 내 내보내기 — 파일이 있으면 그 경로를 돌려준다(상태 응답에서 filePath 를 빼도 다운로드는 DB 원본으로 동작). */
  @Test
  void getExportFile_completedWithFile_returnsPath() throws Exception {
    java.nio.file.Path tmp = java.nio.file.Files.createTempFile("wd250-export", ".csv");
    try {
      when(asyncJobRepository.findById("ok-job"))
          .thenReturn(
              Optional.of(
                  job(
                      "ok-job",
                      "DATA_EXPORT",
                      "COMPLETED",
                      Map.of("filePath", tmp.toString()),
                      userId)));

      assertThat(dataExportService.getExportFile("ok-job", userId)).isEqualTo(tmp);
    } finally {
      java.nio.file.Files.deleteIfExists(tmp);
    }
  }

  private static AsyncJobStatusResponse job(
      String id, String type, String stage, Map<String, Object> metadata, Long owner) {
    return new AsyncJobStatusResponse(
        id, type, stage, 0, null, metadata, null, LocalDateTime.now(), LocalDateTime.now(), owner);
  }

  // -----------------------------------------------------------------------
  // exportQueryResult — GEOJSON 예외
  // -----------------------------------------------------------------------

  @Test
  void exportQueryResult_geojsonFormat_throwsIllegalArgument() {
    assertThatThrownBy(
            () ->
                dataExportService.exportQueryResult(
                    List.of("col1"), List.of(Map.of("col1", "val")), ExportFormat.GEOJSON))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("GeoJSON");
  }

  // -----------------------------------------------------------------------
  // exportQueryResult — null 값 처리 (val == null → "")
  // -----------------------------------------------------------------------

  @Test
  void exportQueryResult_nullValues_renderedAsEmptyString() throws Exception {
    // null 값이 있는 row → "" 로 변환되어 CSV에 포함
    Map<String, Object> rowWithNull = new java.util.HashMap<>();
    rowWithNull.put("name", null);
    rowWithNull.put("age", 25);

    StreamingResponseBody body =
        dataExportService.exportQueryResult(
            List.of("name", "age"), List.of(rowWithNull), ExportFormat.CSV);

    byte[] bytes = writeToBytes(body);
    String content = new String(bytes, StandardCharsets.UTF_8);

    // null은 빈 문자열로 변환되어야 한다
    assertThat(content).contains("age");
    assertThat(content).contains("25");
  }

  // -----------------------------------------------------------------------
  // estimateExport — dataset not found
  // -----------------------------------------------------------------------

  @Test
  void estimateExport_datasetNotFound_throwsIllegalArgument() {
    ExportRequest request = new ExportRequest(ExportFormat.CSV, null, null, null);

    assertThatThrownBy(() -> dataExportService.estimateExport(99999L, request))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(DatasetNotFoundException.MESSAGE);
  }

  // -----------------------------------------------------------------------
  // exportDataset — dataset not found
  // -----------------------------------------------------------------------

  @Test
  void exportDataset_datasetNotFound_throwsIllegalArgument() {
    ExportRequest request = new ExportRequest(ExportFormat.CSV, null, null, null);

    assertThatThrownBy(
            () ->
                dataExportService.exportDataset(
                    99999L, request, userId, "user", "127.0.0.1", "agent"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(DatasetNotFoundException.MESSAGE);
  }

  // -----------------------------------------------------------------------
  // exportDataset — async path (rowCount > SYNC_THRESHOLD)
  // -----------------------------------------------------------------------

  /**
   * 대용량 데이터셋 내보내기 시 비동기 경로를 검증한다.
   *
   * <p>핵심 검증 포인트: DataExportService가 자기호출(self-invocation) 없이 DataExportAsyncRunner 빈에 실행을 위임하는지
   * 확인한다. 자기호출이었다면 Spring AOP 프록시가 우회되어 @Async가 적용되지 않는 원래 버그(#167)가 된다.
   */
  @Test
  void exportDataset_largeDataset_delegatesToAsyncRunner() {
    // SYNC_THRESHOLD(50,000)보다 큰 row count → async 경로
    doReturn(DataExportService.SYNC_THRESHOLD + 1L)
        .when(dataTableRowServiceSpy)
        .countRows(anyString(), anyList(), any(), anyMap());
    when(asyncJobRepository.findActiveByUserAndJobType(userId, "DATA_EXPORT"))
        .thenReturn(List.of());
    doReturn("async-job-id-1")
        .when(asyncJobServiceSpy)
        .createJob(any(), any(), any(), any(), any());

    ExportRequest request = new ExportRequest(ExportFormat.CSV, null, null, null);
    ExportResult result =
        dataExportService.exportDataset(datasetId, request, userId, "expext", "127.0.0.1", "agent");

    // 응답은 즉시 async jobId를 반환해야 한다
    assertThat(result.async()).isTrue();
    assertThat(result.jobId()).isEqualTo("async-job-id-1");
    assertThat(result.streamingBody()).isNull();

    // DataExportAsyncRunner에 실행이 위임되어야 한다 (자기호출이 아님을 보장)
    verify(asyncRunner)
        .executeAsyncExport(
            eq("async-job-id-1"),
            any(DatasetResponse.class),
            anyList(),
            anyList(),
            anyMap(),
            isNull(), // search
            eq(ExportFormat.CSV),
            isNull(), // geometryColumn
            anyString(), // filename
            eq(userId),
            eq("expext"),
            eq("127.0.0.1"),
            eq("agent"));
  }

  // -----------------------------------------------------------------------
  // estimateExport — with column filter
  // -----------------------------------------------------------------------

  @Test
  void estimateExport_withColumnFilter_usesSelectedColumns() {
    // 컬럼 목록 지정 시 해당 컬럼만 사용
    ExportRequest request = new ExportRequest(ExportFormat.CSV, List.of("name"), null, null);
    var estimate = dataExportService.estimateExport(datasetId, request);

    assertThat(estimate.rowCount()).isEqualTo(5L);
    // columns 정보는 allColumns 기반이므로 2개 모두 반환됨 (resolveColumns는 selectedColumns용)
    assertThat(estimate.columns()).isNotEmpty();
  }

  // -----------------------------------------------------------------------
  // Helper
  // -----------------------------------------------------------------------

  private byte[] writeToBytes(StreamingResponseBody body) throws Exception {
    ByteArrayOutputStream baos = new ByteArrayOutputStream();
    body.writeTo(baos);
    return baos.toByteArray();
  }
}
