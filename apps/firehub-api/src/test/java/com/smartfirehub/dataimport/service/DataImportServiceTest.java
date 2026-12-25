package com.smartfirehub.dataimport.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.dataimport.dto.ColumnMappingEntry;
import com.smartfirehub.dataimport.dto.ExportFormat;
import com.smartfirehub.dataimport.dto.ExportRequest;
import com.smartfirehub.dataimport.dto.ExportResult;
import com.smartfirehub.dataimport.dto.ImportPreviewResponse;
import com.smartfirehub.dataimport.dto.ImportResponse;
import com.smartfirehub.dataimport.dto.ImportStartResponse;
import com.smartfirehub.dataimport.dto.ImportValidateResponse;
import com.smartfirehub.dataimport.dto.ParseOptions;
import com.smartfirehub.dataimport.exception.ConcurrentImportException;
import com.smartfirehub.dataimport.exception.FileUnreadableException;
import com.smartfirehub.dataimport.exception.ImportNotFoundException;
import com.smartfirehub.dataimport.exception.InvalidFileHeaderException;
import com.smartfirehub.dataimport.exception.UnsupportedFileTypeException;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.job.service.AsyncJobService;
import com.smartfirehub.support.IntegrationTestBase;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.jobrunr.jobs.Job;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Transactional
class DataImportServiceTest extends IntegrationTestBase {

  @Autowired private DataImportService dataImportService;

  @Autowired private DataExportService dataExportService;

  @Autowired private DatasetService datasetService;

  @Autowired private AuditLogService auditLogService;

  @Autowired private DSLContext dsl;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private AsyncJobService asyncJobService;

  @Autowired private DataValidationService validationService;

  private Long testUserId;
  private Long testDatasetId;

  @BeforeEach
  void setUp() {
    // importFile()이 enqueue 시 TenantContext.require()로 테넌트를 뽑으므로 요청 스코프를 흉내낸다.
    com.smartfirehub.global.tenant.TenantContext.set(1L);

    // Create test user
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "testuser")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Test User")
            .set(USER.EMAIL, "test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    // Create test dataset
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, false, false, null),
            new DatasetColumnRequest("age", "Age", "INTEGER", null, true, false, null),
            new DatasetColumnRequest("email", "Email", "TEXT", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Import Test Dataset",
                "import_test_dataset",
                "Dataset for import testing",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    testDatasetId = dataset.id();
  }

  @AfterEach
  void tearDown() {
    com.smartfirehub.global.tenant.TenantContext.clear();
  }

  @Test
  void importFile_csvWithValidData_returnsResponse() throws Exception {
    // Given
    String csvContent =
        """
        name,age,email
        Alice,30,alice@example.com
        Bob,25,bob@example.com
        """;

    MockMultipartFile file =
        new MockMultipartFile(
            "file", "test.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8));

    // When
    ImportStartResponse response =
        dataImportService.importFile(
            testDatasetId, file, null, testUserId, "Test User", "127.0.0.1", "TestAgent");

    // Then
    assertThat(response.jobId()).isNotNull();
    assertThat(response.status()).isEqualTo("PENDING");
  }

  /**
   * WD-608: 서비스 진입점(importFile·validateImport)도 null 항목·fileColumn 없는 항목을 400 문구로 거부한다 — 컨트롤러를 거치지
   * 않는 호출자도 같은 규칙을 따르게. importFile 은 파일 저장·잡 생성 전에 끝나야 한다(잡이 생기면 201 접수 뒤 실패가 된다).
   */
  @Test
  void importAndValidate_incompleteMappings_throwIllegalArgumentBeforeJob() throws Exception {
    String csvContent =
        """
        name,age,email
        Alice,30,alice@example.com
        """;
    List<ColumnMappingEntry> nullElement = new ArrayList<>();
    nullElement.add(new ColumnMappingEntry("name", "name"));
    nullElement.add(null);
    List<ColumnMappingEntry> missingFileColumn = List.of(new ColumnMappingEntry(null, "name"));

    for (List<ColumnMappingEntry> mappings : List.of(nullElement, missingFileColumn)) {
      MockMultipartFile file =
          Mockito.spy(
              new MockMultipartFile(
                  "file", "test.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8)));

      assertThatThrownBy(
              () ->
                  dataImportService.importFile(
                      testDatasetId,
                      file,
                      mappings,
                      testUserId,
                      "Test User",
                      "127.0.0.1",
                      "TestAgent"))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage(ColumnMappingEntry.INCOMPLETE_MAPPING_MESSAGE);
      assertThatThrownBy(() -> dataImportService.validateImport(testDatasetId, file, mappings))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage(ColumnMappingEntry.INCOMPLETE_MAPPING_MESSAGE);
      // 업로드를 디스크에 쓰지도, 잡을 만들지도 않는다.
      Mockito.verify(file, Mockito.never()).transferTo(Mockito.any(java.io.File.class));
    }
    Mockito.verify(asyncJobService, Mockito.never())
        .createJob(Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any());
  }

  /**
   * 회귀 가드(#312): 같은 데이터셋에 임포트가 이미 진행 중이면 두 번째 요청은 ConcurrentImportException(→409)이어야 한다.
   *
   * <p>V14 partial unique index가 활성 잡을 하나로 제한하므로 두 번째 createJob은 제약 위반을 일으킨다. 이때 DSLContext에
   * ExceptionTranslatorExecuteListener가 등록되어 있어야만 jOOQ 예외가 Spring의
   * DataIntegrityViolationException으로 번역되어 DataImportService의 catch가 매칭된다. 번역기가 빠지면 이 예외가 그대로 새어나가
   * 500이 된다.
   */
  @Test
  void importFile_whenImportAlreadyInProgress_throwsConcurrentImportException() throws Exception {
    // Given: 첫 번째 임포트로 활성(PENDING) 잡을 만든다
    String csvContent =
        """
        name,age,email
        Alice,30,alice@example.com
        """;
    MockMultipartFile first =
        new MockMultipartFile(
            "file", "first.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8));
    ImportStartResponse started =
        dataImportService.importFile(
            testDatasetId, first, null, testUserId, "Test User", "127.0.0.1", "TestAgent");
    assertThat(started.status()).isEqualTo("PENDING");

    // When/Then: 같은 데이터셋에 두 번째 임포트 → 409로 매핑되는 도메인 예외.
    // 활성 잡 사전 확인이 먼저 막으므로 업로드 파일을 디스크에 쓰지도 않는다(WD-253 리뷰 반영).
    MockMultipartFile second =
        Mockito.spy(
            new MockMultipartFile(
                "file", "second.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8)));
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId, second, null, testUserId, "Test User", "127.0.0.1", "TestAgent"))
        .isInstanceOf(ConcurrentImportException.class)
        .hasMessageContaining("이미 진행 중인 임포트가 있습니다");
    Mockito.verify(second, Mockito.never()).transferTo(Mockito.any(java.io.File.class));

    // 사전 확인을 동시에 통과한 요청(경합)은 createJob 의 partial unique index 가 최종으로 막아 같은 409 가 된다.
    Mockito.doReturn(false)
        .when(asyncJobService)
        .hasActiveJob("IMPORT", "dataset", String.valueOf(testDatasetId));
    MockMultipartFile third =
        new MockMultipartFile(
            "file", "third.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8));
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId, third, null, testUserId, "Test User", "127.0.0.1", "TestAgent"))
        .isInstanceOf(ConcurrentImportException.class)
        .hasMessageContaining("이미 진행 중인 임포트가 있습니다");
  }

  @Test
  void importFile_unsupportedFileType_throwsException() {
    // Given
    MockMultipartFile file =
        new MockMultipartFile(
            "file",
            "test.pdf",
            "application/pdf",
            "dummy content".getBytes(StandardCharsets.UTF_8));

    // When/Then
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId, file, null, testUserId, "Test User", null, null))
        .isInstanceOf(UnsupportedFileTypeException.class)
        // WD-250: 한국어 문구, 허용 형식 나열
        .hasMessage(UnsupportedFileTypeException.UNSUPPORTED_EXTENSION)
        .hasMessageContaining("CSV, XLSX, XLS, XLSB");
  }

  @Test
  void importFile_noFileName_throwsException() {
    // Given
    MockMultipartFile file =
        new MockMultipartFile("file", null, "text/csv", "dummy".getBytes(StandardCharsets.UTF_8));

    // When/Then
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId, file, null, testUserId, "Test User", null, null))
        .isInstanceOf(UnsupportedFileTypeException.class)
        .hasMessage(UnsupportedFileTypeException.FILE_NAME_REQUIRED);
  }

  /**
   * 엑셀이 아닌 .xlsx·손상된 OOXML 은 미리보기·사전 검증 모두 한국어 안내 예외(→ 400)로 끝나야 한다(WD-204). 예전엔 미리보기가 빈 200 이 되거나
   * POI 영문 메시지가 그대로 노출됐다.
   */
  @Test
  void previewAndValidate_unreadableExcel_throwKoreanFileUnreadable() {
    byte[][] bodies = {
      "not an excel file".getBytes(StandardCharsets.UTF_8),
      new byte[] {'P', 'K', 3, 4, 'g', 'a', 'r', 'b', 'a', 'g', 'e'}
    };
    for (byte[] body : bodies) {
      MockMultipartFile file =
          new MockMultipartFile(
              "file",
              "fake.xlsx",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              body);
      assertThatThrownBy(() -> dataImportService.previewImport(testDatasetId, file))
          .isInstanceOf(FileUnreadableException.class)
          .hasMessage(FileUnreadableException.EXCEL_UNREADABLE);
      assertThatThrownBy(() -> dataImportService.validateImport(testDatasetId, file, null))
          .isInstanceOf(FileUnreadableException.class)
          .hasMessage(FileUnreadableException.EXCEL_UNREADABLE);
    }
  }

  /**
   * XXE(WD-615): 시트 XML 에 외부 엔티티를 넣은 xlsx 로 미리보기·사전 검증을 부르면 서버 파일 내용이 헤더·매핑 제안에 실려 나갔다. 이제 DOCTYPE
   * 이 있는 시트는 읽지 않고 한국어 안내 예외(→ 400)로 끝나며, 메시지에 파일 내용이 없다.
   */
  @Test
  void previewAndValidate_xlsxWithExternalEntity_rejectedWithoutLeakingFile(
      @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
    String marker = "WD615-SECRET-" + java.util.UUID.randomUUID();
    java.nio.file.Path secret = java.nio.file.Files.writeString(dir.resolve("secret.txt"), marker);
    MockMultipartFile file =
        new MockMultipartFile(
            "file",
            "xxe.xlsx",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            XxeXlsxFixture.xlsx(XxeXlsxFixture.externalEntitySheet(secret)));

    assertThatThrownBy(() -> dataImportService.previewImport(testDatasetId, file))
        .isInstanceOf(FileUnreadableException.class)
        .hasMessage(FileUnreadableException.EXCEL_UNREADABLE);
    assertThatThrownBy(() -> dataImportService.validateImport(testDatasetId, file, null))
        .isInstanceOf(FileUnreadableException.class)
        .hasMessage(FileUnreadableException.EXCEL_UNREADABLE);
  }

  @Test
  void previewImport_fullCsv_countsAllRows() throws Exception {
    // Given - 완전한 CSV (partial=false, 기본 경로)
    String csvContent =
        """
        name,age,email
        Alice,30,alice@example.com
        Bob,25,bob@example.com
        Carol,40,carol@example.com
        """;
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "test.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8));

    // When
    ImportPreviewResponse preview = dataImportService.previewImport(testDatasetId, file);

    // Then - 전체 파일이므로 전체 행수(3)를 정확히 계산한다
    assertThat(preview.fileHeaders()).containsExactly("name", "age", "email");
    assertThat(preview.totalRows()).isEqualTo(3);
  }

  /** 숨긴 첫 시트 「숨김」(헤더 hidden_col)과 보이는 「데이터」(헤더 name·age·email, 2행)로 된 xlsx 업로드 파일. */
  private static MockMultipartFile hiddenFirstXlsxUpload() throws Exception {
    try (org.apache.poi.xssf.usermodel.XSSFWorkbook wb =
            new org.apache.poi.xssf.usermodel.XSSFWorkbook();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      var hidden = wb.createSheet("숨김");
      hidden.createRow(0).createCell(0).setCellValue("hidden_col");
      hidden.createRow(1).createCell(0).setCellValue("x");
      var data = wb.createSheet("데이터");
      var h = data.createRow(0);
      h.createCell(0).setCellValue("name");
      h.createCell(1).setCellValue("age");
      h.createCell(2).setCellValue("email");
      data.createRow(1).createCell(0).setCellValue("Alice");
      data.createRow(2).createCell(0).setCellValue("Bob");
      hidden.setSelected(false);
      wb.setActiveSheet(1);
      wb.setSelectedTab(1);
      wb.setSheetHidden(0, true);
      wb.write(out);
      return new MockMultipartFile(
          "file",
          "sheets.xlsx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          out.toByteArray());
    }
  }

  /** 엑셀 미리보기는 읽은 시트 이름과 시트 목록(숨김 여부 포함)을 알려 주고, 기본으로 첫 번째 보이는 시트를 읽는다(WD-253). */
  @Test
  void previewImport_xlsx_reportsSheetsAndReadsFirstVisibleSheet() throws Exception {
    ImportPreviewResponse preview =
        dataImportService.previewImport(testDatasetId, hiddenFirstXlsxUpload());

    assertThat(preview.sheetName()).isEqualTo("데이터");
    assertThat(preview.sheets())
        .containsExactly(
            new com.smartfirehub.dataimport.dto.ExcelSheetInfo("숨김", true),
            new com.smartfirehub.dataimport.dto.ExcelSheetInfo("데이터", false));
    assertThat(preview.fileHeaders()).containsExactly("name", "age", "email");
    assertThat(preview.totalRows()).isEqualTo(2);
  }

  @Test
  void previewImport_xlsx_withSheetName_readsThatSheet() throws Exception {
    ImportPreviewResponse preview =
        dataImportService.previewImport(
            testDatasetId,
            hiddenFirstXlsxUpload(),
            new ParseOptions(",", "AUTO", true, 0, "숨김"),
            false);

    assertThat(preview.sheetName()).isEqualTo("숨김");
    assertThat(preview.fileHeaders()).containsExactly("hidden_col");
    assertThat(preview.sampleRows()).extracting(r -> r.get("hidden_col")).containsExactly("x");
    assertThat(preview.totalRows()).isEqualTo(1);
    assertThat(preview.sheets()).hasSize(2);
  }

  @Test
  void previewAndValidate_xlsx_unknownSheet_isKorean400() throws Exception {
    ParseOptions missing = new ParseOptions(",", "AUTO", true, 0, "없음");
    assertThatThrownBy(
            () ->
                dataImportService.previewImport(
                    testDatasetId, hiddenFirstXlsxUpload(), missing, false))
        .isInstanceOf(UnsupportedFileTypeException.class)
        .hasMessage("'없음' 시트를 찾을 수 없습니다. 파일에 있는 시트: 숨김(숨김), 데이터");
    assertThatThrownBy(
            () ->
                dataImportService.validateImport(
                    testDatasetId,
                    hiddenFirstXlsxUpload(),
                    List.of(new ColumnMappingEntry("name", "name")),
                    missing))
        .isInstanceOf(UnsupportedFileTypeException.class)
        .hasMessageStartingWith("'없음' 시트를 찾을 수 없습니다.");
  }

  /**
   * 가져오기 시작에서 지정한 시트가 없으면 잡을 만들기 전에 미리보기와 같은 한국어 400 으로 거절해야 한다 — 잡 행이 생기지 않으므로 다음 가져오기가 409 로 막히지
   * 않는다(코드 리뷰 반영).
   */
  @Test
  void importFile_xlsx_unknownSheet_rejectedBeforeJobIsCreated() throws Exception {
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId,
                    hiddenFirstXlsxUpload(),
                    null,
                    testUserId,
                    "Test User",
                    "127.0.0.1",
                    "TestAgent",
                    new ParseOptions(",", "AUTO", true, 0, "없음")))
        .isInstanceOf(UnsupportedFileTypeException.class)
        .hasMessage("'없음' 시트를 찾을 수 없습니다. 파일에 있는 시트: 숨김(숨김), 데이터");
    Mockito.verify(asyncJobService, Mockito.never())
        .createJob(Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any());

    // 있는 시트(숨긴 시트 포함)를 지정하면 정상적으로 잡이 시작된다. 숨긴 시트의 열(hidden_col)은 컬럼 이름과 달라 매핑을 준다(WD-1941).
    ImportStartResponse ok =
        dataImportService.importFile(
            testDatasetId,
            hiddenFirstXlsxUpload(),
            List.of(new ColumnMappingEntry("hidden_col", "name")),
            testUserId,
            "Test User",
            "127.0.0.1",
            "TestAgent",
            new ParseOptions(",", "AUTO", true, 0, "숨김"));
    assertThat(ok.status()).isEqualTo("PENDING");
  }

  /**
   * 시트를 지정하지 않은 가져오기 시작도 잡을 만들기 전에 시트를 정한다 — 보이는 시트가 없는 통합 문서는 미리보기와 같은 한국어 400 으로 바로 끝나고 잡 행이 생기지
   * 않는다(WD-253 리뷰 반영).
   */
  @Test
  void importFile_xlsx_allSheetsHidden_rejectedBeforeJobIsCreated() throws Exception {
    MockMultipartFile allHidden;
    try (org.apache.poi.xssf.usermodel.XSSFWorkbook wb =
            new org.apache.poi.xssf.usermodel.XSSFWorkbook();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      wb.createSheet("A").createRow(0).createCell(0).setCellValue("name");
      wb.createSheet("B").createRow(0).createCell(0).setCellValue("name");
      wb.setSheetHidden(0, true);
      wb.setSheetHidden(1, true);
      wb.write(out);
      allHidden =
          new MockMultipartFile(
              "file",
              "hidden.xlsx",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              out.toByteArray());
    }
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId,
                    allHidden,
                    null,
                    testUserId,
                    "Test User",
                    "127.0.0.1",
                    "TestAgent",
                    ParseOptions.defaults()))
        .isInstanceOf(UnsupportedFileTypeException.class)
        .hasMessageStartingWith("보이는 시트가 없습니다.");
    Mockito.verify(asyncJobService, Mockito.never())
        .createJob(Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any());
  }

  /** 열 이름이 데이터셋 컬럼(name·age·email)과 하나도 겹치지 않는 xlsx 업로드 파일(WD-1941). */
  private static MockMultipartFile noMatchingXlsxUpload() throws Exception {
    return new MockMultipartFile(
        "file",
        "nomatch.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        FileHeaderLimitsTest.xlsx(List.of("x", "y"), List.of("1")));
  }

  /** 내용을 그대로 담은 CSV 업로드 파일 — 열 이름을 테스트마다 정하기 위해서다(WD-1941). */
  private static MockMultipartFile csvUpload(String content) {
    return new MockMultipartFile(
        "file", "test.csv", "text/csv", content.getBytes(StandardCharsets.UTF_8));
  }

  /**
   * WD-1941: 데이터셋 컬럼에 들어갈 열이 하나도 없으면(매핑 없이 이름 불일치, 또는 모두 「가져오지 않음」) 시작 요청이 잡을 만들기 전에 400 으로 끝나야 한다.
   * CSV·엑셀 모두 같다.
   */
  @Test
  void importFile_noMatchingColumn_rejectedBeforeJobIsCreated() throws Exception {
    List<ColumnMappingEntry> skipAll = List.of(new ColumnMappingEntry("name", null));
    record Attempt(MockMultipartFile file, List<ColumnMappingEntry> mappings) {}
    List<Attempt> attempts =
        List.of(
            new Attempt(csvUpload("x,y\n1,2\n"), null),
            new Attempt(csvUpload("name,y\n1,2\n"), skipAll),
            new Attempt(noMatchingXlsxUpload(), null));

    for (Attempt attempt : attempts) {
      assertThatThrownBy(
              () ->
                  dataImportService.importFile(
                      testDatasetId,
                      attempt.file(),
                      attempt.mappings(),
                      testUserId,
                      "Test User",
                      "127.0.0.1",
                      "TestAgent"))
          .isExactlyInstanceOf(InvalidFileHeaderException.class)
          .hasMessage(DataImportService.NO_IMPORTABLE_COLUMN);
    }
    Mockito.verify(asyncJobService, Mockito.never())
        .createJob(Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any());
  }

  /** WD-1941: 거절된 시작 요청은 잡을 남기지 않으므로 같은 데이터셋의 다음 가져오기가 409 로 막히지 않는다. */
  @Test
  void importFile_afterNoMatchingColumnRejection_nextImportStarts() throws Exception {
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId,
                    csvUpload("x,y\n1,2\n"),
                    null,
                    testUserId,
                    "Test User",
                    "127.0.0.1",
                    "TestAgent"))
        .isExactlyInstanceOf(InvalidFileHeaderException.class);

    ImportStartResponse next =
        dataImportService.importFile(
            testDatasetId,
            csvUpload("name,age,email\nAlice,30,alice@example.com\n"),
            null,
            testUserId,
            "Test User",
            "127.0.0.1",
            "TestAgent");

    assertThat(next.status()).isEqualTo("PENDING");
  }

  /**
   * 시트 목록이 깨진 xlsb: 미리보기는 첫 시트로 떨어져 그 이름을 돌려주고, 화면·AI 는 그 이름을 검증·가져오기에 다시 보낸다. 그 이름으로 검증·가져오기가 되어야
   * 한다 — 예전에 가져와지던 파일이 계속 가져와지게(PR #792 리뷰).
   */
  @Test
  void corruptXlsb_previewSheetNameRoundTripsToValidateAndImport() throws Exception {
    byte[] xlsb = ExcelStreamingParserTest.xlsbWithUnreadableSheetList();
    java.util.function.Supplier<MockMultipartFile> upload =
        () ->
            new MockMultipartFile(
                "file", "old.xlsb", "application/vnd.ms-excel.sheet.binary.macroEnabled.12", xlsb);

    ImportPreviewResponse preview = dataImportService.previewImport(testDatasetId, upload.get());
    assertThat(preview.sheetName()).isEqualTo("첫째");
    assertThat(preview.fileHeaders()).containsExactly("sheet");

    ParseOptions sameSheet = new ParseOptions(",", "AUTO", true, 0, preview.sheetName());
    assertThat(
            dataImportService.validateImport(
                testDatasetId,
                upload.get(),
                List.of(new ColumnMappingEntry("sheet", "name")),
                sameSheet))
        .isNotNull();
    // 시트의 열(sheet)은 컬럼 이름과 달라 검증과 같은 매핑을 준다(WD-1941).
    ImportStartResponse started =
        dataImportService.importFile(
            testDatasetId,
            upload.get(),
            List.of(new ColumnMappingEntry("sheet", "name")),
            testUserId,
            "Test User",
            "127.0.0.1",
            "TestAgent",
            sameSheet);
    assertThat(started.status()).isEqualTo("PENDING");
  }

  /** 잡 생성이 중복(409) 밖의 이유로 실패해도 저장해 둔 업로드 파일을 tmp 에 남기지 않는다(PR #792 리뷰). */
  @Test
  void importFile_createJobFails_deletesSavedUpload() throws Exception {
    java.nio.file.Path tempDir =
        java.nio.file.Path.of(System.getProperty("java.io.tmpdir"), "firehub-imports");
    java.nio.file.Files.createDirectories(tempDir);
    java.util.Set<java.nio.file.Path> before;
    try (var stream = java.nio.file.Files.list(tempDir)) {
      before = stream.collect(java.util.stream.Collectors.toSet());
    }
    // 잡 생성 시점에 이번 호출이 저장한 파일을 잡아 두고 DB 오류처럼 실패시킨다
    java.util.Set<java.nio.file.Path> savedDuringCall = new java.util.HashSet<>();
    Mockito.doAnswer(
            inv -> {
              try (var stream = java.nio.file.Files.list(tempDir)) {
                stream
                    .filter(p -> !before.contains(p))
                    .filter(p -> p.getFileName().toString().startsWith("import-"))
                    .forEach(savedDuringCall::add);
              }
              throw new IllegalStateException("DB 연결 실패");
            })
        .when(asyncJobService)
        .createJob(Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any());

    MockMultipartFile file =
        new MockMultipartFile(
            "file", "test.csv", "text/csv", "name\nAlice\n".getBytes(StandardCharsets.UTF_8));
    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId, file, null, testUserId, "Test User", "127.0.0.1", "TestAgent"))
        .isInstanceOf(IllegalStateException.class);

    assertThat(savedDuringCall).isNotEmpty();
    assertThat(savedDuringCall).allSatisfy(p -> assertThat(p).doesNotExist());
  }

  /** WD-1930: 255자를 넘는 이름은 배경 잡에도 자른 이름으로 넘긴다 — 잡 행과 감사 로그가 같은 이름을 남기고 잡 페이로드가 커지지 않게. */
  @Test
  void importFile_overlongName_enqueuesTruncatedName() throws Exception {
    // 잡을 저장소에 남기지 않고 넘어온 내용만 받는다.
    ArgumentCaptor<Job> job = ArgumentCaptor.forClass(Job.class);
    Mockito.doAnswer(inv -> inv.getArgument(0)).when(storageProviderSpy).save(job.capture());
    MockMultipartFile file =
        new MockMultipartFile(
            "file",
            "가".repeat(300) + ".csv",
            "text/csv",
            "name\nAlice\n".getBytes(StandardCharsets.UTF_8));

    List<TransactionSynchronization> before =
        TransactionSynchronizationManager.getSynchronizations();
    dataImportService.importFile(
        testDatasetId, file, null, testUserId, "Test User", "127.0.0.1", "TestAgent");
    // 잡은 커밋 뒤에 등록되는데 이 테스트의 트랜잭션은 커밋되지 않는다 — 이번 호출이 건 커밋 뒤 작업만 직접 부른다.
    for (TransactionSynchronization s : TransactionSynchronizationManager.getSynchronizations()) {
      if (!before.contains(s)) {
        s.afterCommit();
      }
    }

    List<Object> args = Arrays.asList(job.getValue().getJobDetails().getJobParameterValues());
    try {
      assertThat(args).contains("가".repeat(251) + ".csv");
    } finally {
      // 잡이 실제로 돌지 않아 지워지지 않는 임시 파일 — 올린 파일(filePath)과 파싱 옵션(parseOptsPath)을 함께 지운다.
      java.nio.file.Files.deleteIfExists(java.nio.file.Path.of((String) args.get(2)));
      java.nio.file.Files.deleteIfExists(java.nio.file.Path.of((String) args.get(4)));
    }
  }

  // ── WD-369: 이름이 빈 열이 둘 이상이면 그 열은 매핑할 수 없다 ─────────────────────────

  /** 빈 이름 열 둘(1·2번째) + name 열. 행 Map 에서 빈 이름 키("")가 겹친다(WD-369). */
  private static MockMultipartFile twoBlankHeaderCsv() {
    return new MockMultipartFile(
        "file", "blank2.csv", "text/csv", ",,name\nx1,x2,Alice\n".getBytes(StandardCharsets.UTF_8));
  }

  private static final String TWO_BLANK_MESSAGE =
      "이름이 비어 있는 열이 2개라 어느 열을 가져올지 구분할 수 없습니다 (1·2번째 열). 열 이름을 넣은 뒤 다시 올려 주세요.";

  /** 빈 이름 열 둘 중 하나를 매핑하면 사전 검증이 400(InvalidFileHeaderException) + 한국어 사유로 거절된다(WD-369). */
  @Test
  void validateImport_twoBlankHeaders_mappingBlankColumn_rejectedInKorean() {
    List<ColumnMappingEntry> mappings =
        java.util.Arrays.asList(
            new ColumnMappingEntry("", "email"),
            new ColumnMappingEntry("", null),
            new ColumnMappingEntry("name", "name"));

    assertThatThrownBy(
            () -> dataImportService.validateImport(testDatasetId, twoBlankHeaderCsv(), mappings))
        .isInstanceOf(InvalidFileHeaderException.class)
        .hasMessage(TWO_BLANK_MESSAGE);
  }

  /** 가져오기 시작도 같은 규칙으로 잡을 만들기 전에 거절한다 — 「진행 중」 잡이 남지 않는다(WD-369). */
  @Test
  void importFile_twoBlankHeaders_mappingBlankColumn_rejectedBeforeJobIsCreated() {
    List<ColumnMappingEntry> mappings =
        java.util.Arrays.asList(
            new ColumnMappingEntry("", null),
            new ColumnMappingEntry("", "email"),
            new ColumnMappingEntry("name", "name"));

    assertThatThrownBy(
            () ->
                dataImportService.importFile(
                    testDatasetId,
                    twoBlankHeaderCsv(),
                    mappings,
                    testUserId,
                    "Test User",
                    "127.0.0.1",
                    "TestAgent"))
        .isInstanceOf(InvalidFileHeaderException.class)
        .hasMessage(TWO_BLANK_MESSAGE);
    Mockito.verify(asyncJobService, Mockito.never())
        .createJob(Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any(), Mockito.any());
  }

  /** 빈 이름 열이 둘 이상이어도 매핑하지 않으면 파일은 그대로 받는다(끝 빈 열 파일 회귀 방지, WD-369). */
  @Test
  void twoBlankHeaders_unmapped_validateAndImportSucceed() throws Exception {
    List<ColumnMappingEntry> mappings =
        java.util.Arrays.asList(
            new ColumnMappingEntry("", null),
            new ColumnMappingEntry("", null),
            new ColumnMappingEntry("name", "name"));

    ImportValidateResponse res =
        dataImportService.validateImport(testDatasetId, twoBlankHeaderCsv(), mappings);
    assertThat(res.validRows()).isEqualTo(1);
    assertThat(res.errorRows()).isZero();

    ImportStartResponse started =
        dataImportService.importFile(
            testDatasetId,
            twoBlankHeaderCsv(),
            mappings,
            testUserId,
            "Test User",
            "127.0.0.1",
            "TestAgent");
    assertThat(started.status()).isEqualTo("PENDING");
  }

  /** 빈 이름 열이 하나뿐이면 키가 겹치지 않으므로 매핑할 수 있다(WD-369). */
  @Test
  void singleBlankHeader_mapped_validateAndImportSucceed() throws Exception {
    MockMultipartFile file =
        new MockMultipartFile(
            "file",
            "blank1.csv",
            "text/csv",
            "name,\nAlice,a@x.com\n".getBytes(StandardCharsets.UTF_8));
    List<ColumnMappingEntry> mappings =
        List.of(new ColumnMappingEntry("name", "name"), new ColumnMappingEntry("", "email"));

    ImportValidateResponse res = dataImportService.validateImport(testDatasetId, file, mappings);
    assertThat(res.validRows()).isEqualTo(1);
    assertThat(res.errorRows()).isZero();

    ImportStartResponse started =
        dataImportService.importFile(
            testDatasetId, file, mappings, testUserId, "Test User", "127.0.0.1", "TestAgent");
    assertThat(started.status()).isEqualTo("PENDING");
  }

  /** 빈 이름이라도 글자가 다르면("" 와 " ") 행 Map 키가 겹치지 않으므로 매핑할 수 있다(WD-369). */
  @Test
  void blankHeadersWithDifferentRawNames_mapped_validateSucceeds() throws Exception {
    MockMultipartFile file =
        new MockMultipartFile(
            "file",
            "blank-space.csv",
            "text/csv",
            ", ,name\na@x.com,x2,Alice\n".getBytes(StandardCharsets.UTF_8));
    List<ColumnMappingEntry> mappings =
        java.util.Arrays.asList(
            new ColumnMappingEntry("", "email"),
            new ColumnMappingEntry(" ", null),
            new ColumnMappingEntry("name", "name"));

    ImportValidateResponse res = dataImportService.validateImport(testDatasetId, file, mappings);
    assertThat(res.validRows()).isEqualTo(1);
    assertThat(res.errorRows()).isZero();
  }

  @Test
  void previewImport_csv_hasNoSheetInfo() throws Exception {
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "t.csv", "text/csv", "name\nAlice\n".getBytes(StandardCharsets.UTF_8));
    ImportPreviewResponse preview =
        dataImportService.previewImport(
            testDatasetId, file, new ParseOptions(",", "AUTO", true, 0, "무시됨"), false);
    assertThat(preview.sheetName()).isNull();
    assertThat(preview.sheets()).isNull();
    assertThat(preview.fileHeaders()).containsExactly("name");
  }

  /**
   * 대용량 CSV 미리보기 슬라이스(413 회피) 회귀 방지: 프론트가 앞부분만 잘라 보내면 파일 끝의 마지막 행이 열린 따옴표로 끝날 수 있다. partial=true일 때
   * 전체 행수 계산(countRows, 파일 끝까지 스캔)을 건너뛰어 예외 없이 헤더+샘플을 반환해야 한다. 샘플 5행은 파일 앞에서 조기 종료하므로 잘린 꼬리에 닿지
   * 않는다.
   */
  @Test
  void previewImport_partialTruncatedCsv_skipsCountAndDoesNotThrow() throws Exception {
    // Given - 마지막 행이 닫히지 않은 따옴표로 끝나는(파일 중간에서 잘린) CSV.
    // 완전한 데이터 행 6개 뒤에 잘린 행 1개 → 샘플 5행은 잘린 행에 닿지 않는다.
    String truncatedCsv =
        "name,age,email\n"
            + "Alice,30,a@x.com\n"
            + "Bob,25,b@x.com\n"
            + "Carol,40,c@x.com\n"
            + "Dave,35,d@x.com\n"
            + "Eve,28,e@x.com\n"
            + "Frank,50,f@x.com\n"
            + "Grace,22,\"unterminated"; // 열린 따옴표 상태로 EOF
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "big.csv", "text/csv", truncatedCsv.getBytes(StandardCharsets.UTF_8));

    // When - partial=true
    ImportPreviewResponse preview =
        dataImportService.previewImport(testDatasetId, file, ParseOptions.defaults(), true);

    // Then - 예외 없이 헤더/샘플 반환, 전체 행수는 미계산(-1)
    assertThat(preview.fileHeaders()).containsExactly("name", "age", "email");
    assertThat(preview.sampleRows()).hasSize(5);
    assertThat(preview.totalRows()).isEqualTo(-1);
  }

  /**
   * validateImport는 전량 검증이 아니라 파일 앞 200행만 샘플 검사한다(대용량 파일에서도 O(샘플)로 즉시 응답, N1). 5000행 CSV 중
   * 2001~2100행(샘플 범위 밖)에서 name을 비워 필수값 오류를 유발해도, 샘플(앞 200행)에는 포함되지 않으므로 검증 결과에 그 오류가 나타나지 않아야 한다.
   */
  @Test
  void validateImport_largeCsvSpanningMultipleBatches_onlySamplesFirst200Rows() throws Exception {
    // Given - 5000행 CSV, 2001~2100행만 name 비움(필수값 위반, 샘플 범위 밖)
    StringBuilder csv = new StringBuilder("name,age,email\n");
    for (int i = 1; i <= 5000; i++) {
      boolean invalid = i >= 2001 && i <= 2100;
      String name = invalid ? "" : "User" + i;
      csv.append(name)
          .append(",")
          .append(20 + (i % 60))
          .append(",user")
          .append(i)
          .append("@x.com\n");
    }
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "big.csv", "text/csv", csv.toString().getBytes(StandardCharsets.UTF_8));

    List<ColumnMappingEntry> mappings =
        List.of(
            new ColumnMappingEntry("name", "name"),
            new ColumnMappingEntry("age", "age"),
            new ColumnMappingEntry("email", "email"));

    // When
    ImportValidateResponse result = dataImportService.validateImport(testDatasetId, file, mappings);

    // Then - 5000행 전체가 아니라 앞 200행만 검사되고, 그 200행은 모두 유효(오류는 2001행 이후에만 있음)
    assertThat(result.sampled()).isTrue();
    assertThat(result.sampleSize()).isEqualTo(200);
    assertThat(result.errorRows()).isZero();
    assertThat(result.validRows()).isEqualTo(200);
    assertThat(result.errors()).isEmpty();
  }

  /** validateImport가 spill한 임시 파일을 finally에서 삭제하는지 확인한다(누수 방지). */
  @Test
  void validateImport_afterCall_cleansUpTempFile() throws Exception {
    // Given
    String csvContent = "name,age,email\nAlice,30,a@x.com\nBob,25,b@x.com\n";
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "small.csv", "text/csv", csvContent.getBytes(StandardCharsets.UTF_8));
    List<ColumnMappingEntry> mappings =
        List.of(new ColumnMappingEntry("name", "name"), new ColumnMappingEntry("age", "age"));

    java.nio.file.Path tempDir =
        java.nio.file.Path.of(System.getProperty("java.io.tmpdir"), "firehub-imports");
    java.nio.file.Files.createDirectories(tempDir);
    long before;
    try (var stream = java.nio.file.Files.list(tempDir)) {
      before = stream.count();
    }

    // When
    dataImportService.validateImport(testDatasetId, file, mappings);

    // Then - 호출 직후 temp 디렉터리에 남은 파일 수가 늘어나지 않아야 한다
    long after;
    try (var stream = java.nio.file.Files.list(tempDir)) {
      after = stream.count();
    }
    assertThat(after).isEqualTo(before);
  }

  @Test
  void getImportsByDatasetId_withAuditLogs_returnsImports() {
    // Given - directly log an import audit entry
    Map<String, Object> metadata =
        Map.of(
            "fileName", "test.csv",
            "fileSize", 1024,
            "fileType", "CSV",
            "totalRows", 10,
            "successRows", 10,
            "errorRows", 0);

    auditLogService.log(
        testUserId,
        "Test User",
        "IMPORT",
        "dataset",
        String.valueOf(testDatasetId),
        "파일 임포트: test.csv",
        null,
        null,
        "SUCCESS",
        null,
        metadata);

    // When
    List<ImportResponse> imports =
        dataImportService.getImportsByDatasetId(testDatasetId, 0, 20).content();

    // Then
    assertThat(imports).hasSize(1);
    assertThat(imports.get(0).fileName()).isEqualTo("test.csv");
    assertThat(imports.get(0).status()).isEqualTo("COMPLETED");
    assertThat(imports.get(0).successRows()).isEqualTo(10);
  }

  /** 테스트용 가져오기 감사 기록 한 건을 남기고 id 를 돌려준다(WD-535). */
  private Long logImport(Long datasetId, String actionType, String fileName) {
    return auditLogService.log(
        testUserId,
        "Test User",
        actionType,
        "dataset",
        String.valueOf(datasetId),
        "파일 임포트: " + fileName,
        null,
        null,
        "SUCCESS",
        null,
        Map.of("fileName", fileName, "totalRows", 1, "successRows", 1, "errorRows", 0));
  }

  /**
   * WD-535: 가져오기 이력은 SQL 에서 최신 순(action_time desc, id desc)으로 잘라 한 페이지만 돌려주고, 전체 건수는 따로 센다.
   *
   * <p>테스트 트랜잭션 안에서는 NOW() 가 같아 기록 시각이 모두 같다 — 그래서 id desc 보조 정렬이 순서를 정하는지, 시각을 미래로 옮긴 한 건이 맨 앞에
   * 오는지(action_time 우선)를 함께 본다. 다른 데이터셋·다른 행위(EXPORT) 기록은 건수에 들지 않아야 한다.
   */
  @Test
  void getImportsByDatasetId_pagesNewestFirstInSqlWithTotalCount() {
    List<Long> ids = new ArrayList<>();
    for (int i = 0; i < 25; i++) {
      ids.add(logImport(testDatasetId, "IMPORT", String.format("f%02d.csv", i)));
    }
    // f03 의 기록 시각을 한 시간 뒤로 옮겨 가장 최신으로 만든다 — id 보다 action_time 이 먼저 정렬 키인지 확인.
    dsl.execute(
        "update audit_log set action_time = now() + interval '1 hour' where id = ?", ids.get(3));
    // 건수에 들면 안 되는 기록: 같은 데이터셋의 내보내기, 다른 데이터셋의 가져오기
    logImport(testDatasetId, "EXPORT", "export.csv");
    logImport(testDatasetId + 100000, "IMPORT", "other.csv");

    var first = dataImportService.getImportsByDatasetId(testDatasetId, 0, 20);
    assertThat(first.totalElements()).isEqualTo(25);
    assertThat(first.totalPages()).isEqualTo(2);
    assertThat(first.page()).isZero();
    assertThat(first.size()).isEqualTo(20);
    assertThat(first.content()).hasSize(20);
    assertThat(first.content())
        .extracting(ImportResponse::fileName)
        .startsWith("f03.csv", "f24.csv", "f23.csv");

    var second = dataImportService.getImportsByDatasetId(testDatasetId, 1, 20);
    assertThat(second.totalElements()).isEqualTo(25);
    assertThat(second.page()).isEqualTo(1);
    // 첫 페이지 20건(f03, f24..f06)을 뺀 나머지가 같은 순서로 이어진다 — 겹치거나 빠지는 행이 없다.
    assertThat(second.content())
        .extracting(ImportResponse::fileName)
        .containsExactly("f05.csv", "f04.csv", "f02.csv", "f01.csv", "f00.csv");

    // 범위 밖 페이지는 빈 목록이지만 건수는 그대로다.
    var beyond = dataImportService.getImportsByDatasetId(testDatasetId, 5, 20);
    assertThat(beyond.content()).isEmpty();
    assertThat(beyond.totalElements()).isEqualTo(25);
  }

  @Test
  void getImportById_returnsImport() {
    // Given
    Map<String, Object> metadata =
        Map.of(
            "fileName", "test.csv",
            "fileSize", 2048,
            "fileType", "CSV",
            "totalRows", 5,
            "successRows", 5,
            "errorRows", 0);

    Long auditId =
        auditLogService.log(
            testUserId,
            "Test User",
            "IMPORT",
            "dataset",
            String.valueOf(testDatasetId),
            "파일 임포트: test.csv",
            null,
            null,
            "SUCCESS",
            null,
            metadata);

    // When
    ImportResponse retrieved = dataImportService.getImportById(testDatasetId, auditId);

    // Then
    assertThat(retrieved.id()).isEqualTo(auditId);
    assertThat(retrieved.fileName()).isEqualTo("test.csv");
    assertThat(retrieved.status()).isEqualTo("COMPLETED");
  }

  @Test
  void getImportById_wrongDataset_throwsException() {
    // Given
    Map<String, Object> metadata =
        Map.of("fileName", "test.csv", "fileSize", 100, "fileType", "CSV");

    Long auditId =
        auditLogService.log(
            testUserId,
            "Test User",
            "IMPORT",
            "dataset",
            String.valueOf(testDatasetId),
            "파일 임포트: test.csv",
            null,
            null,
            "SUCCESS",
            null,
            metadata);

    // Create another dataset
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse anotherDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Another Dataset", "another_dataset", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    // When/Then
    // WD-250: 다른 데이터셋의 가져오기는 없는 가져오기와 같은 404 문구(존재를 드러내지 않음)
    assertThatThrownBy(() -> dataImportService.getImportById(anotherDataset.id(), auditId))
        .isInstanceOf(ImportNotFoundException.class)
        .hasMessage(ImportNotFoundException.MESSAGE);
  }

  /** WD-250: 없는 가져오기 id — 400 「Import not found: N」 대신 404 한국어. */
  @Test
  void getImportById_missingId_throwsImportNotFound() {
    assertThatThrownBy(() -> dataImportService.getImportById(testDatasetId, Long.MAX_VALUE))
        .isInstanceOf(ImportNotFoundException.class)
        .hasMessage(ImportNotFoundException.MESSAGE);
  }

  /** WD-250: 같은 데이터셋의 가져오기가 아닌 감사 기록(내보내기) id 는 가져오기 이력으로 보이지 않고 404 다. */
  @Test
  void getImportById_exportAuditId_throwsImportNotFound() {
    Long exportAuditId =
        auditLogService.log(
            testUserId,
            "Test User",
            "DATA_EXPORT",
            "dataset",
            String.valueOf(testDatasetId),
            "CSV 내보내기 완료 (1행)",
            null,
            null,
            "SUCCESS",
            null,
            Map.of("format", "CSV", "rowCount", 1));

    assertThatThrownBy(() -> dataImportService.getImportById(testDatasetId, exportAuditId))
        .isInstanceOf(ImportNotFoundException.class)
        .hasMessage(ImportNotFoundException.MESSAGE);
  }

  @Test
  void exportDataset_csv_generatesValidCsv() throws Exception {
    // Given - directly process import synchronously for test
    String filePath =
        createTempCsvFile("name,age,email\nAlice,30,alice@example.com\nBob,25,bob@example.com");
    dataImportService.processImport(
        "test-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "test.csv",
        100L,
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // When
    ExportRequest request = new ExportRequest(ExportFormat.CSV, null, null, null);
    ExportResult result =
        dataExportService.exportDataset(
            testDatasetId, request, testUserId, "testuser", "127.0.0.1", "test");

    // Then
    assertThat(result.streamingBody()).isNotNull();
    java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
    result.streamingBody().writeTo(baos);
    String csvOutput = baos.toString(StandardCharsets.UTF_8);
    assertThat(csvOutput).contains("Name");
    assertThat(csvOutput).contains("Age");
    assertThat(csvOutput).contains("Email");
  }

  /**
   * processImport가 Files.newInputStream() 스트리밍 경로를 통해 대용량 파일을 byte[] 로드 없이 파싱·적재하는지 검증한다. 실제 OOM 재현
   * 없이도 스트리밍 코드 경로가 정상 동작함을 확인한다.
   */
  @Test
  void processImport_csvViaStreaming_insertsRowsWithoutLoadingAllBytes() throws Exception {
    // Given: 1000행 CSV 파일을 임시 파일로 생성 (스트리밍 경로 검증)
    StringBuilder csv = new StringBuilder("name,age,email\n");
    for (int i = 0; i < 1000; i++) {
      csv.append("User")
          .append(i)
          .append(",")
          .append(20 + i % 80)
          .append(",user")
          .append(i)
          .append("@example.com\n");
    }
    String filePath = createTempCsvFile(csv.toString());

    // When: processImport 직접 호출 (Jobrunr 잡 메서드, 스트리밍 InputStream 사용)
    dataImportService.processImport(
        "stream-test-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "stream_test.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // Then: 1000행 전부 적재됐는지 확인
    var count =
        dataDsl.fetchCount(
            dataDsl
                .select()
                .from(
                    org.jooq.impl.DSL.table(
                        org.jooq.impl.DSL.name("data", "import_test_dataset"))));
    assertThat(count).isEqualTo(1000);
  }

  /**
   * fail-fast 회귀 테스트(Task2): 검증(Pass1)이 첫 오류가 나오는 배치에서 즉시 스트림을 중단해야 한다. 날짜/타입 불일치로 63만 행이 전량 실패하는
   * 파일을 끝까지 기다리던 문제를 방지한다. 3000행(배치 2개 분량)을 모두 실패시키되, fail-fast가 동작하면 첫 배치(2000행)만 검증하고 멈추므로 실패
   * 메시지의 오류 수가 2000에 그친다.
   *
   * <p>옛(#7/#168/#169) 계약은 "유효 행이 하나도 없이 오류만 임계치(1000)를 넘을 때만" 조기 중단하고, 일부라도 유효 행이 있으면 (부분 성공) 계속
   * 진행해 유효 행을 적재했다. Task2는 이 부분 적재 자체를 제거하므로 — 오류가 하나라도 나오면(임계치 무관) 즉시 중단하고 0행 실패로 귀결된다. 이 테스트는 그 새
   * 계약(오류 수 무관 즉시 중단 + fail-fast 메시지)에 맞게 갱신됐다.
   */
  @Test
  void processImport_allRowsFailBeyondThreshold_abortsEarly() throws Exception {
    // Given: age(INTEGER)에 숫자가 아닌 값을 넣어 모든 행이 검증 실패하는 3000행 CSV
    StringBuilder csv = new StringBuilder("name,age,email\n");
    for (int i = 0; i < 3000; i++) {
      csv.append("User").append(i).append(",notanumber,u").append(i).append("@example.com\n");
    }
    String filePath = createTempCsvFile(csv.toString());

    // When: APPEND 모드로 processImport 직접 호출
    dataImportService.processImport(
        "abort-test-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "abort_test.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // Then: fail-fast 메시지로 실패 처리되고, 첫 배치(2000행)까지만 검증했음을 오류 수로 확인
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("abort-test-job-id"), msg.capture());
    assertThat(msg.getValue()).startsWith("검증 실패로 한 행도 적재되지 않았습니다 (오류 2000건)");

    // 대상 테이블에는 아무 행도 적재되지 않아야 한다(부분 적재 없음)
    var count =
        dataDsl.fetchCount(
            dataDsl
                .select()
                .from(
                    org.jooq.impl.DSL.table(
                        org.jooq.impl.DSL.name("data", "import_test_dataset"))));
    assertThat(count).isZero();
  }

  /**
   * .xls 확장자 파일이 UnsupportedFileTypeException 없이 수락되는지 검증한다. XLS 허용 화이트리스트 추가(Task 6) 이후
   * importFile이 PENDING 상태를 반환해야 한다.
   */
  @Test
  void importFile_xlsExtension_isAccepted() throws Exception {
    // Given: HSSFWorkbook으로 단순 XLS 파일(헤더 "name", 데이터 행 "alice") 생성
    HSSFWorkbook workbook = new HSSFWorkbook();
    var sheet = workbook.createSheet("Sheet1");
    var header = sheet.createRow(0);
    header.createCell(0).setCellValue("name");
    var dataRow = sheet.createRow(1);
    dataRow.createCell(0).setCellValue("alice");

    ByteArrayOutputStream baos = new ByteArrayOutputStream();
    workbook.write(baos);
    workbook.close();
    byte[] xlsBytes = baos.toByteArray();

    MockMultipartFile file =
        new MockMultipartFile("file", "sample.xls", "application/vnd.ms-excel", xlsBytes);

    // When: importFile 호출 시 UnsupportedFileTypeException이 발생하지 않아야 함
    ImportStartResponse response =
        dataImportService.importFile(
            testDatasetId, file, null, testUserId, "Test User", "127.0.0.1", "TestAgent");

    // Then: 정상적으로 잡이 등록되어 PENDING 상태 반환
    assertThat(response).isNotNull();
    assertThat(response.jobId()).isNotNull();
    assertThat(response.status()).isEqualTo("PENDING");
  }

  /**
   * 운영 재현 회귀 테스트(#281): 파일 안에 같은 PK가 중복된 데이터를 UPSERT 모드로 임포트해도 실패하지 않아야 한다.
   *
   * <p>수정 전에는 중복 PK 행이 한 배치의 INSERT ... ON CONFLICT DO UPDATE 안에 들어가 Postgres "cannot affect row a
   * second time" 오류로 배치 전체가 실패했다. 수정 후에는 last-write-wins로 dedup되어 정상 적재되고, 같은 PK는 파일의 마지막 값이 남아야
   * 한다.
   */
  @Test
  void processImport_upsertWithWithinFileDuplicatePk_collapsesLastWins() throws Exception {
    // Given: PK 컬럼(code)을 가진 데이터셋 생성
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("code", "Code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("label", "Label", "TEXT", null, true, false, null, false));
    DatasetDetailResponse pkDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Upsert Dedup Dataset",
                "upsert_dedup_dataset",
                "UPSERT 중복 PK 회귀 테스트용",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    // 같은 code(A001)가 두 번 등장 — UPSERT 시 마지막 값(second)이 이겨야 한다
    String csv =
        """
        code,label
        A001,first
        A002,other
        A001,second
        """;
    String filePath = createTempCsvFile(csv);

    // When: UPSERT 모드로 processImport 직접 호출 (수정 전이면 여기서 배치 실패)
    dataImportService.processImport(
        "upsert-dedup-job-id",
        pkDataset.id(),
        filePath,
        "",
        "",
        "upsert_dedup.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "UPSERT",
        1L);

    // Then: 중복이 접혀 2행만 적재되고, A001의 label은 마지막 값 'second'여야 한다
    var rows =
        dataDsl
            .select()
            .from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", "upsert_dedup_dataset")))
            .fetch();
    assertThat(rows).hasSize(2);

    String a001Label =
        rows.stream()
            .filter(r -> "A001".equals(r.get("code")))
            .map(r -> (String) r.get("label"))
            .findFirst()
            .orElse(null);
    assertThat(a001Label).isEqualTo("second");
  }

  /**
   * 운영 재현 회귀 테스트(#281): REPLACE 모드도 파일 내 중복 PK가 있으면 truncate 후 plain insert 단계에서 unique index를 위반해
   * 실패한다. UPSERT와 동일 근본 원인이며, REPLACE는 파일이 새 진실이므로 last-write-wins dedup이 의미상 타당하다.
   */
  @Test
  void processImport_replaceWithWithinFileDuplicatePk_collapsesLastWins() throws Exception {
    // Given: PK 컬럼(code)을 가진 데이터셋 생성
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("code", "Code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("label", "Label", "TEXT", null, true, false, null, false));
    DatasetDetailResponse pkDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Replace Dedup Dataset",
                "replace_dedup_dataset",
                "REPLACE 중복 PK 회귀 테스트용",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    // 같은 code(A001)가 두 번 등장 — REPLACE 시 마지막 값(second)이 남아야 한다
    String csv =
        """
        code,label
        A001,first
        A002,other
        A001,second
        """;
    String filePath = createTempCsvFile(csv);

    // When: REPLACE 모드로 processImport 직접 호출 (수정 전이면 unique index 위반으로 실패)
    dataImportService.processImport(
        "replace-dedup-job-id",
        pkDataset.id(),
        filePath,
        "",
        "",
        "replace_dedup.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "REPLACE",
        1L);

    // Then: 중복이 접혀 2행만 남고, A001의 label은 마지막 값 'second'여야 한다
    var rows =
        dataDsl
            .select()
            .from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", "replace_dedup_dataset")))
            .fetch();
    assertThat(rows).hasSize(2);

    String a001Label =
        rows.stream()
            .filter(r -> "A001".equals(r.get("code")))
            .map(r -> (String) r.get("label"))
            .findFirst()
            .orElse(null);
    assertThat(a001Label).isEqualTo("second");
  }

  // ---------------------------------------------------------------------------
  // Task 8: processImport 청크 스트리밍(OOM 회피) 회귀 테스트
  // ---------------------------------------------------------------------------

  /**
   * 피크 메모리 회귀 테스트: processImport가 전체 파일(4500행)을 한 번에 메모리에 올려 단일 validate() 호출로 처리하지 않고,
   * BATCH_SIZE(2000) 이하 크기의 배치로 나누어 여러 번 validate를 호출하는지 검증한다. DataValidationService.validate를 스파이해
   * 각 호출의 rows 크기를 기록 — 기존(전체 로드) 구현이면 단일 호출에 4500행이 전달되어 이 테스트가 실패한다.
   */
  @Test
  void processImport_appendStreaming_neverPassesMoreThanBatchSizeRowsAtOnce() throws Exception {
    // Given: BATCH_SIZE(2000)를 넘는 4500행 CSV
    StringBuilder csv = new StringBuilder("name,age,email\n");
    for (int i = 0; i < 4500; i++) {
      csv.append("User")
          .append(i)
          .append(",")
          .append(20 + i % 60)
          .append(",user")
          .append(i)
          .append("@example.com\n");
    }
    String filePath = createTempCsvFile(csv.toString());

    List<Integer> batchSizesSeen = new ArrayList<>();
    Mockito.doAnswer(
            invocation -> {
              List<?> rows = invocation.getArgument(0);
              batchSizesSeen.add(rows.size());
              return invocation.callRealMethod();
            })
        .when(validationService)
        // 임포트 잡은 매핑 유무와 상관없이 열 날짜 순서 상태를 함께 넘기는 오버로드를 부른다(WD-246)
        .validateWithMapping(
            Mockito.anyList(), Mockito.anyList(), Mockito.any(), Mockito.anyInt(), Mockito.any());

    // When
    dataImportService.processImport(
        "peak-batch-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "peak_batch.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // Then: validate가 여러 번(배치 단위) 호출되고, 매 호출의 행 수가 BATCH_SIZE(2000) 이하여야 한다
    assertThat(batchSizesSeen).isNotEmpty();
    assertThat(batchSizesSeen.size()).isGreaterThan(1);
    assertThat(batchSizesSeen).allMatch(size -> size <= 2000);
  }

  /**
   * APPEND 스트리밍: BATCH_SIZE(2000)보다 많은 행을 가진 CSV를 임포트해도 유효 행 전부가 적재되고, 각 단계(검증/삽입) 내에서 progress 콜백의
   * processedRows가 단조 증가(non-decreasing)하는지 검증한다.
   *
   * <p>Task2(검증→삽입 2단계 분리) 갱신: 예전엔 검증+삽입이 한 배치 안에서 함께 일어나 하나의 processedRows 카운터가 파일 전체에 걸쳐 계속 증가했다.
   * 이제는 Pass1(검증, processedRows 0→전체)과 Pass2(삽입, processedRows 0→전체)가 완전히 분리된 별개 단계이므로, 단계 전환
   * 시점(VALIDATING→INSERTING)에 processedRows가 되돌아가는 것은 "정직한 스테퍼"의 의도된 동작이다(Pass2가 Pass1의 카운터를 이어받으면
   * 오히려 삽입 진행이 100%에 멈춘 것처럼 보여 부정확하다). 따라서 이 테스트는 단계별로 나눠 그 안에서만 단조성을 확인하고, 배치 경계를 넘는 리셋 회귀만 잡는다.
   */
  @Test
  void processImport_appendStreaming_largeCsv_insertsAllRowsWithMonotonicProgress()
      throws Exception {
    // Given: BATCH_SIZE(2000)를 넘는 4500행 CSV
    StringBuilder csv = new StringBuilder("name,age,email\n");
    for (int i = 0; i < 4500; i++) {
      csv.append("User")
          .append(i)
          .append(",")
          .append(20 + i % 60)
          .append(",user")
          .append(i)
          .append("@example.com\n");
    }
    String filePath = createTempCsvFile(csv.toString());

    List<String> statusesSeen = new ArrayList<>();
    List<Integer> processedRowsSeen = new ArrayList<>();
    org.mockito.stubbing.Answer<Object> recordProgress =
        invocation -> {
          String status = invocation.getArgument(1);
          Map<String, Object> metadata = invocation.getArgument(4);
          Object processed = metadata.get("processedRows");
          if (processed instanceof Integer p) {
            statusesSeen.add(status);
            processedRowsSeen.add(p);
          }
          return invocation.callRealMethod();
        };
    Mockito.doAnswer(recordProgress)
        .when(asyncJobService)
        .updateProgress(
            Mockito.anyString(),
            Mockito.anyString(),
            Mockito.anyInt(),
            Mockito.anyString(),
            Mockito.anyMap());
    // APPEND 삽입 단계 진행률은 긴 삽입 트랜잭션과 독립 커밋하는 경로로 나간다(WD-386) — 같은 기록기로 함께 잡는다.
    Mockito.doAnswer(recordProgress)
        .when(asyncJobService)
        .updateProgressInNewTransaction(
            Mockito.anyString(),
            Mockito.anyString(),
            Mockito.anyInt(),
            Mockito.anyString(),
            Mockito.anyMap());

    // When
    dataImportService.processImport(
        "append-streaming-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "large_append.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // Then: 전체 행이 적재됐어야 한다
    var count =
        dataDsl.fetchCount(
            dataDsl
                .select()
                .from(
                    org.jooq.impl.DSL.table(
                        org.jooq.impl.DSL.name("data", "import_test_dataset"))));
    assertThat(count).isEqualTo(4500);

    // 검증(VALIDATING) 단계 내에서 processedRows가 단조 증가해야 한다 — 여러 배치가 있었음을 확인.
    List<Integer> validatingRows = new ArrayList<>();
    List<Integer> insertingRows = new ArrayList<>();
    for (int i = 0; i < statusesSeen.size(); i++) {
      if ("VALIDATING".equals(statusesSeen.get(i))) {
        validatingRows.add(processedRowsSeen.get(i));
      } else if ("INSERTING".equals(statusesSeen.get(i))) {
        insertingRows.add(processedRowsSeen.get(i));
      }
    }
    assertThat(validatingRows.size()).isGreaterThan(1);
    for (int i = 1; i < validatingRows.size(); i++) {
      assertThat(validatingRows.get(i)).isGreaterThanOrEqualTo(validatingRows.get(i - 1));
    }
    // 삽입(INSERTING) 단계 내에서도 배치 경계를 넘어 processedRows가 단조 증가해야 한다.
    assertThat(insertingRows.size()).isGreaterThan(1);
    for (int i = 1; i < insertingRows.size(); i++) {
      assertThat(insertingRows.get(i)).isGreaterThanOrEqualTo(insertingRows.get(i - 1));
    }
  }

  /**
   * UPSERT 스트리밍: 배치 경계(BATCH_SIZE=2000)를 넘나드는 위치에 동일 PK가 등장해도 staging 테이블 기반 promote가
   * last-write-wins로 정확히 처리하는지 검증한다. 첫 배치 끝(code A001)과 마지막 배치(code A001)에 값이 다르게 등장.
   */
  @Test
  void processImport_upsertStreaming_duplicatePkAcrossBatches_lastWriteWinsAndDropsStaging()
      throws Exception {
    // Given: PK 컬럼(code)을 가진 데이터셋
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("code", "Code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("label", "Label", "TEXT", null, true, false, null, false));
    DatasetDetailResponse pkDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Upsert Streaming Dataset",
                "upsert_streaming_dataset",
                "UPSERT 배치 경계 dedup 테스트용",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    // 2500행: 1행(A001,first) + 2498개 다른 코드 + 마지막 1행(A001,last) — A001이 첫 배치와 이후에 걸쳐 등장
    StringBuilder csv = new StringBuilder("code,label\n");
    csv.append("A001,first\n");
    for (int i = 0; i < 2498; i++) {
      csv.append("CODE").append(i).append(",value").append(i).append("\n");
    }
    csv.append("A001,last\n");
    String filePath = createTempCsvFile(csv.toString());

    // When
    dataImportService.processImport(
        "upsert-streaming-job-id",
        pkDataset.id(),
        filePath,
        "",
        "",
        "upsert_streaming.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "UPSERT",
        1L);

    // Then: A001은 마지막 값('last')이 남고, 총 2499개 고유 row(2498 CODE + A001)가 있어야 한다
    var rows =
        dataDsl
            .select()
            .from(
                org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", "upsert_streaming_dataset")))
            .fetch();
    assertThat(rows).hasSize(2499);

    String a001Label =
        rows.stream()
            .filter(r -> "A001".equals(r.get("code")))
            .map(r -> (String) r.get("label"))
            .findFirst()
            .orElse(null);
    assertThat(a001Label).isEqualTo("last");

    // staging 테이블이 정리되었는지 확인 (stg_import_* 패턴의 테이블이 남아있지 않아야 함)
    var stagingTables =
        dataDsl.fetch(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'data' AND"
                + " table_name LIKE 'stg_import_%'");
    assertThat(stagingTables).isEmpty();
  }

  /**
   * REPLACE(PK 有) 스트리밍: staging에 적재 후 promoteStagingToReplace로 truncate+insert가 원자적으로 처리되고, 완료 후
   * staging 테이블이 정리되는지 검증한다.
   */
  @Test
  void processImport_replaceWithPkStreaming_truncateAndPromoteAndDropsStaging() throws Exception {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("code", "Code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("label", "Label", "TEXT", null, true, false, null, false));
    DatasetDetailResponse pkDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Replace Streaming Dataset",
                "replace_streaming_dataset",
                "REPLACE 스트리밍 테스트용",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    // 기존 데이터 1건 미리 적재 — REPLACE 후에는 사라져야 한다
    String seedCsv = "code,label\nOLD001,old-value\n";
    String seedFilePath = createTempCsvFile(seedCsv);
    dataImportService.processImport(
        "seed-job-id",
        pkDataset.id(),
        seedFilePath,
        "",
        "",
        "seed.csv",
        (long) seedCsv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    String csv = "code,label\nA001,first\nA002,second\n";
    String filePath = createTempCsvFile(csv);

    // When
    dataImportService.processImport(
        "replace-streaming-job-id",
        pkDataset.id(),
        filePath,
        "",
        "",
        "replace_streaming.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "REPLACE",
        1L);

    // Then: 기존 OLD001은 사라지고 새 2행만 존재
    var rows =
        dataDsl
            .select()
            .from(
                org.jooq.impl.DSL.table(
                    org.jooq.impl.DSL.name("data", "replace_streaming_dataset")))
            .fetch();
    assertThat(rows).hasSize(2);
    assertThat(rows.stream().map(r -> (String) r.get("code")))
        .containsExactlyInAnyOrder("A001", "A002");

    var stagingTables =
        dataDsl.fetch(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'data' AND"
                + " table_name LIKE 'stg_import_%'");
    assertThat(stagingTables).isEmpty();
  }

  /**
   * WD-387: 업서트·교체(PK)에서 파일 안에 같은 키가 여러 번 있으면 키마다 마지막 행만 반영한다. 그때 버린 앞 행 수(duplicateKeyRows)와 업서트의
   * 추가·갱신 수를 완료 결과와 이력에 남겨, 「성공 N행」과 실제 반영 행 수가 다른 이유를 알 수 있어야 한다.
   */
  @Test
  void processImport_duplicateKeysInFile_reportsDuplicateAndAppliedCounts() throws Exception {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("code", "Code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("qty", "Qty", "INTEGER", null, true, false, null, false));
    DatasetDetailResponse pkDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Dup Key Dataset",
                "dup_key_dataset",
                "WD-387",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    // 교체: 5행 파일, 키 3개(X·Y 두 번) → 3행 반영, 2행은 같은 키로 버림
    String replaceCsv = "code,qty\nX,1\nY,2\nX,3\nZ,4\nY,5\n";
    dataImportService.processImport(
        "dup-replace-job",
        pkDataset.id(),
        createTempCsvFile(replaceCsv),
        "",
        "",
        "rep_dup.csv",
        (long) replaceCsv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "REPLACE",
        1L);
    ArgumentCaptor<Map<String, Object>> replaceResult = ArgumentCaptor.forClass(Map.class);
    Mockito.verify(asyncJobService)
        .completeJob(Mockito.eq("dup-replace-job"), replaceResult.capture());
    assertThat(replaceResult.getValue())
        .containsEntry("successRows", 5)
        .containsEntry("duplicateKeyRows", 2)
        .doesNotContainKeys("insertedRows", "updatedRows");

    // 업서트: 기존 X·Y·Z 에 W 새 키 + X 두 번 → 추가 1(W)·갱신 1(X)·같은 키로 버림 1
    String upsertCsv = "code,qty\nX,10\nW,7\nX,11\n";
    dataImportService.processImport(
        "dup-upsert-job",
        pkDataset.id(),
        createTempCsvFile(upsertCsv),
        "",
        "",
        "ups_dup.csv",
        (long) upsertCsv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "UPSERT",
        1L);
    ArgumentCaptor<Map<String, Object>> upsertResult = ArgumentCaptor.forClass(Map.class);
    Mockito.verify(asyncJobService)
        .completeJob(Mockito.eq("dup-upsert-job"), upsertResult.capture());
    assertThat(upsertResult.getValue())
        .containsEntry("successRows", 3)
        .containsEntry("insertedRows", 1)
        .containsEntry("updatedRows", 1)
        .containsEntry("duplicateKeyRows", 1);

    // 이력에도 같은 키로 버린 행 수가 남는다(최신 순)
    List<ImportResponse> imports =
        dataImportService.getImportsByDatasetId(pkDataset.id(), 0, 20).content();
    assertThat(imports)
        .extracting(ImportResponse::fileName, ImportResponse::duplicateKeyRows)
        .contains(
            org.assertj.core.groups.Tuple.tuple("rep_dup.csv", 2),
            org.assertj.core.groups.Tuple.tuple("ups_dup.csv", 1));
    // 실제 데이터: X 는 마지막 값 11, W 추가
    var qtyByCode =
        dataDsl
            .select()
            .from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", "dup_key_dataset")))
            .fetchMap(r -> (String) r.get("code"), r -> ((Number) r.get("qty")).intValue());
    assertThat(qtyByCode).containsEntry("X", 11).containsEntry("W", 7).hasSize(4);
  }

  /**
   * BLOCKER 회귀 테스트: REPLACE(PK 無) 모드에서 파일 전체 행이 검증 실패하면, lazy truncate가 발동하지 않아 기존 데이터가 보존되어야 한다.
   * 스트리밍 전환 전 원자적 truncate+insert 로직이 "전량 무효" 케이스에서도 대상 테이블을 건드리지 않아야 한다.
   */
  @Test
  void processImport_replaceNoPkAllRowsInvalid_preservesExistingData() throws Exception {
    // Given: PK 없는 데이터셋에 기존 데이터 1건 시딩
    String seedCsv = "name,age,email\nAlice,30,alice@example.com\n";
    String seedFilePath = createTempCsvFile(seedCsv);
    dataImportService.processImport(
        "seed-no-pk-job-id",
        testDatasetId,
        seedFilePath,
        "",
        "",
        "seed.csv",
        (long) seedCsv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // 전량 무효(age가 필수 아니지만 name이 필수 — 비워서 위반)
    String invalidCsv = "name,age,email\n,20,a@x.com\n,21,b@x.com\n";
    String filePath = createTempCsvFile(invalidCsv);

    // When: REPLACE 모드로 임포트 (전량 실패해야 함)
    dataImportService.processImport(
        "replace-no-pk-all-invalid-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "invalid.csv",
        (long) invalidCsv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "REPLACE",
        1L);

    // Then: 기존 데이터(Alice)가 여전히 존재해야 한다 — truncate가 발동하지 않았어야 함
    var rows =
        dataDsl
            .select()
            .from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", "import_test_dataset")))
            .fetch();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("name")).isEqualTo("Alice");
  }

  /** REPLACE(PK 無) 기존 동작 보존 회귀: 정상 데이터는 여전히 truncate 후 정상 적재된다. */
  @Test
  void processImport_replaceNoPk_normalData_truncatesAndInserts() throws Exception {
    // Given: 기존 데이터 시딩
    String seedCsv = "name,age,email\nOld,99,old@example.com\n";
    String seedFilePath = createTempCsvFile(seedCsv);
    dataImportService.processImport(
        "seed-no-pk-normal-job-id",
        testDatasetId,
        seedFilePath,
        "",
        "",
        "seed.csv",
        (long) seedCsv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    String csv = "name,age,email\nAlice,30,alice@example.com\nBob,25,bob@example.com\n";
    String filePath = createTempCsvFile(csv);

    // When
    dataImportService.processImport(
        "replace-no-pk-normal-job-id",
        testDatasetId,
        filePath,
        "",
        "",
        "replace.csv",
        (long) csv.length(),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "REPLACE",
        1L);

    // Then: Old는 사라지고 Alice/Bob만 존재
    var rows =
        dataDsl
            .select()
            .from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", "import_test_dataset")))
            .fetch();
    assertThat(rows).hasSize(2);
    assertThat(rows.stream().map(r -> (String) r.get("name")))
        .containsExactlyInAnyOrder("Alice", "Bob");
  }

  // 참고: UPSERT NULL-PK fail-fast 경로(validatePrimaryKeys의 NULL 체크)는 DatasetService가
  // "기본 키 필드는 NULL 을 허용할 수 없습니다"로 PK 컬럼의 isNullable=true 생성 자체를 막기 때문에,
  // 일반 validate()가 먼저 필수값 누락으로 걸러 실질적으로 도달 불가능한 방어 코드다(기존 코드도 동일).
  // 이 제약으로 인해 공개 API로는 이 경로를 재현할 수 없다. 대신 DataImportFailureNotificationTest 가
  // validatePrimaryKeys 결과를 스텁해 이 경로의 실패 처리(실패 알림 1회, WD-102)를 고정한다.

  private String createTempCsvFile(String content) throws Exception {
    java.nio.file.Path tempDir =
        java.nio.file.Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    java.nio.file.Files.createDirectories(tempDir);
    java.nio.file.Path tempFile = java.nio.file.Files.createTempFile(tempDir, "test-", ".csv");
    java.nio.file.Files.writeString(tempFile, content, StandardCharsets.UTF_8);
    return tempFile.toString();
  }
}
