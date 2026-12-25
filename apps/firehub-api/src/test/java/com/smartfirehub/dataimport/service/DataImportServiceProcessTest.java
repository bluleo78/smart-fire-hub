package com.smartfirehub.dataimport.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataimport.dto.ColumnMappingEntry;
import com.smartfirehub.dataimport.exception.FileUnreadableException;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.job.service.AsyncJobService;
import com.smartfirehub.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * Task2: 임포트 잡(processImport)이 검증(Pass1, fail-fast)과 삽입(Pass2)을 완전히 분리해, 오류가 하나라도 있으면 부분 적재 없이 0행으로
 * 실패해야 함을 검증한다. 기존(옛) 계약은 "일부 유효 행은 보존"(#7/#168/#169, APPEND 부분 성공)이었으나, 이 잡의 fail-fast 재설계로 뒤집힌다 —
 * 이 계약 변경 자체가 이 테스트 클래스의 핵심 목적이다.
 */
@Transactional
class DataImportServiceProcessTest extends IntegrationTestBase {

  @Autowired private DataImportService dataImportService;

  @Autowired private DatasetService datasetService;

  @Autowired private DSLContext dsl;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private AsyncJobService asyncJobService;

  private Long testUserId;

  @BeforeEach
  void setUp() {
    testUserId =
        dsl.insertInto(com.smartfirehub.jooq.Tables.USER)
            .set(com.smartfirehub.jooq.Tables.USER.USERNAME, "process_test_user")
            .set(com.smartfirehub.jooq.Tables.USER.PASSWORD, "password")
            .set(com.smartfirehub.jooq.Tables.USER.NAME, "Process Test User")
            .set(com.smartfirehub.jooq.Tables.USER.EMAIL, "process_test@example.com")
            .returning(com.smartfirehub.jooq.Tables.USER.ID)
            .fetchOne()
            .getId();
  }

  private Long createDatasetWithBigintColumn(String tableName) {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, false, false, null),
            new DatasetColumnRequest("amount", "Amount", "INTEGER", null, false, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Process Fail-Fast Dataset " + tableName,
                tableName,
                "fail-fast 회귀 테스트용",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);
    return dataset.id();
  }

  /** badRowIndex(1-based, 헤더 제외 데이터 행 기준)가 -1이면 전량 유효, 그 외에는 해당 행의 amount를 비숫자 값으로 채운다. */
  private Path writeCsv(int rows, int badRowIndex) throws Exception {
    StringBuilder csv = new StringBuilder("name,amount\n");
    for (int i = 1; i <= rows; i++) {
      String amount = (i == badRowIndex) ? "notanumber" : String.valueOf(1000 + i);
      csv.append("User").append(i).append(",").append(amount).append("\n");
    }
    return writeRawCsv(csv.toString());
  }

  /** 헤더까지 직접 정한 CSV 임시 파일을 만든다 — 데이터셋 컬럼과 다른 열 이름도 쓸 수 있다. */
  private Path writeRawCsv(String content) throws Exception {
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path tempFile = Files.createTempFile(tempDir, "process-test-", ".csv");
    Files.writeString(tempFile, content, StandardCharsets.UTF_8);
    return tempFile;
  }

  private long countRows(String tableName) {
    return dataDsl.fetchCount(
        dataDsl.select().from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", tableName))));
  }

  @Test
  void append_failsFast_noPartialInsert_whenErrorInLaterBatch() throws Exception {
    // given: BIGINT(INTEGER) 컬럼 'amount' 데이터셋, 5000행 중 4001번째 행만 비숫자(불량) — 3번째 배치(4000~)에서 오류
    String tableName = "process_failfast_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path csv = writeCsv(5000, 4001);

    // when: APPEND 모드로 processImport 직접 호출 (Jobrunr 잡 메서드의 실제 테스트 진입점)
    dataImportService.processImport(
        "process-failfast-job-id",
        datasetId,
        csv.toString(),
        "",
        "",
        "process_failfast.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // then: 첫 오류에서 중단 → target 테이블에 0행(부분 적재 없음), 잡은 실패 처리
    assertThat(countRows(tableName)).isZero();

    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("process-failfast-job-id"), msg.capture());
    // 매핑 없는(no-mapping) 경로이므로 validate()의 영문 오류 메시지("Row 4001: ...")를 통해
    // rowIndexBase가 파일 전역 기준으로 정확히 threading됐음을 확인한다.
    assertThat(msg.getValue()).contains("4001");
  }

  /** 임포트 잡 경로에서도 엑셀이 아닌 .xlsx 는 한국어 안내로 실패해야 한다(WD-204). 예전엔 범용 「관리자에게 문의」 문구로 끝나 원인을 알 수 없었다. */
  @Test
  void xlsx_notExcel_failsJobWithKoreanMessage() throws Exception {
    String tableName = "process_fake_xlsx_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path fake = Files.createTempFile(tempDir, "process-fake-", ".xlsx");
    Files.writeString(fake, "not an excel file", StandardCharsets.UTF_8);

    dataImportService.processImport(
        "process-fake-xlsx-job-id",
        datasetId,
        fake.toString(),
        "",
        "",
        "fake.xlsx",
        Files.size(fake),
        "XLSX",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("process-fake-xlsx-job-id"), msg.capture());
    assertThat(msg.getValue()).isEqualTo(FileUnreadableException.EXCEL_UNREADABLE);
    assertThat(countRows(tableName)).isZero();
  }

  @Test
  void append_insertsAll_whenAllValid() throws Exception {
    String tableName = "process_allvalid_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path csv = writeCsv(5000, -1);

    dataImportService.processImport(
        "process-allvalid-job-id",
        datasetId,
        csv.toString(),
        "",
        "",
        "process_allvalid.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    assertThat(countRows(tableName)).isEqualTo(5000);
    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
  }

  /**
   * WD-255: CSV 의 빈 줄·쉼표만 있는 줄은 모든 값이 비어 있는 행으로 적재되지 않고 건너뛴다. 건너뛴 수는 잡 결과와 감사 로그의 skippedRows 로 남아
   * 화면에 「빈 행 건너뜀」으로 보인다.
   */
  @Test
  void append_skipsBlankAndCommaOnlyLines_reportsSkippedRows() throws Exception {
    String tableName = "process_blank_rows_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path csv = Files.createTempFile(tempDir, "process-blank-", ".csv");
    Files.writeString(csv, "name,amount\nUser1,1001\n\n,\nUser2,1002\n\n", StandardCharsets.UTF_8);

    dataImportService.processImport(
        "process-blank-job-id",
        datasetId,
        csv.toString(),
        "",
        "",
        "process_blank.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    // 데이터 2행만 적재되고, 모든 값이 NULL 인 행은 없다
    assertThat(countRows(tableName)).isEqualTo(2);
    assertThat(
            dataDsl.fetchCount(
                dataDsl
                    .select()
                    .from(org.jooq.impl.DSL.table(org.jooq.impl.DSL.name("data", tableName)))
                    .where(org.jooq.impl.DSL.field(org.jooq.impl.DSL.name("name")).isNull())))
        .isZero();

    // 잡 결과: 전체·성공은 데이터 행 기준, 건너뛴 빈 행 3개
    @SuppressWarnings("unchecked")
    ArgumentCaptor<java.util.Map<String, Object>> result =
        ArgumentCaptor.forClass(java.util.Map.class);
    Mockito.verify(asyncJobService)
        .completeJob(Mockito.eq("process-blank-job-id"), result.capture());
    assertThat(result.getValue())
        .containsEntry("totalRows", 2)
        .containsEntry("successRows", 2)
        .containsEntry("skippedRows", 3);

    // 감사 로그 metadata 에도 같은 값이 남는다
    String metadata =
        dsl.fetchValue(
                "SELECT metadata->>'skippedRows' FROM audit_log WHERE resource_id = ? AND action_type"
                    + " = 'IMPORT' ORDER BY id DESC LIMIT 1",
                String.valueOf(datasetId))
            .toString();
    assertThat(metadata).isEqualTo("3");
  }

  // ---- WD-160: 위치(GEOMETRY) 컬럼 임포트 ----

  private Long createGeometryDataset(String tableName) {
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Geometry Import " + tableName,
                tableName,
                "WD-160 GEOMETRY 임포트 회귀",
                null,
                "TABLE",
                "SOURCE",
                List.of(
                    new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null),
                    new DatasetColumnRequest("geom", "Geom", "GEOMETRY", null, true, false, null)),
                null),
            testUserId);
    return dataset.id();
  }

  private Path writeGeometryCsv(String body) throws Exception {
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path tempFile = Files.createTempFile(tempDir, "geom-import-", ".csv");
    Files.writeString(tempFile, "name,geom\n" + body, StandardCharsets.UTF_8);
    return tempFile;
  }

  private void runImport(String jobId, Long datasetId, Path csv, String mode) throws Exception {
    runImport(jobId, datasetId, csv, "", mode);
  }

  /** 열 매핑 JSON 파일 경로(없으면 빈 문자열)까지 넘기는 형태. */
  private void runImport(String jobId, Long datasetId, Path csv, String mappingsPath, String mode)
      throws Exception {
    dataImportService.processImport(
        jobId,
        datasetId,
        csv.toString(),
        mappingsPath,
        "",
        "geom.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        mode,
        1L);
  }

  /** 이름 → ST_AsText(geom) (NULL 이면 null) — 위치 값이 GeoJSON 에서 실제 geometry 로 들어갔는지 본다. */
  private java.util.Map<String, String> geometries(String tableName) {
    java.util.Map<String, String> out = new java.util.HashMap<>();
    dataDsl
        .fetch("SELECT name, ST_AsText(geom) AS wkt FROM data.\"" + tableName + "\"")
        .forEach(r -> out.put(r.get("name", String.class), r.get("wkt", String.class)));
    return out;
  }

  private static final String GEOM_ROWS =
      "서울,\"{\"\"type\"\":\"\"Point\"\",\"\"coordinates\"\":[127,37.5]}\"\n"
          + "부산,\"{\"\"type\"\":\"\"Point\"\",\"\"coordinates\"\":[129,35.1]}\"\n"
          + "빈값,\n";

  @Test
  void append_insertsGeometryFromGeoJson() throws Exception {
    // 수정 전: GeoJSON 문자열이 varchar 로 묶여 "column geom is of type geometry but expression is of
    // type character varying" 로 잡이 실패하고 0행이었다
    String tableName = "process_geom_append";
    Long datasetId = createGeometryDataset(tableName);
    runImport("geom-append-job", datasetId, writeGeometryCsv(GEOM_ROWS), "APPEND");

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    java.util.Map<String, String> geoms = geometries(tableName);
    assertThat(geoms).hasSize(3);
    assertThat(geoms.get("서울")).isEqualTo("POINT(127 37.5)");
    assertThat(geoms.get("부산")).isEqualTo("POINT(129 35.1)");
    assertThat(geoms.get("빈값")).isNull();
  }

  @Test
  void replaceWithoutPk_insertsGeometryFromGeoJson() throws Exception {
    // PK 없는 REPLACE 도 대상 테이블에 바로 넣는 경로 — APPEND 와 같은 결함이었다
    String tableName = "process_geom_replace";
    Long datasetId = createGeometryDataset(tableName);
    runImport("geom-replace-job", datasetId, writeGeometryCsv(GEOM_ROWS), "REPLACE");

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    assertThat(geometries(tableName))
        .containsEntry("서울", "POINT(127 37.5)")
        .containsEntry("부산", "POINT(129 35.1)")
        .hasSize(3);
  }

  @Test
  void append_allNullGeometry_succeeds() throws Exception {
    // 위치 값이 모두 비어 있는 파일 — 수정 전에도 성공했다(NULL 은 geometry 로 들어간다). 타입 캐스트를 넣은 뒤에도 그대로인지 지키는 회귀 가드
    String tableName = "process_geom_null";
    Long datasetId = createGeometryDataset(tableName);
    runImport("geom-null-job", datasetId, writeGeometryCsv("가,\n나,\n"), "APPEND");

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    assertThat(countRows(tableName)).isEqualTo(2);
  }

  @Test
  void append_featureGeoJson_storesInnerGeometry() throws Exception {
    // WD-201: 행 추가·편집과 같은 규칙 — Feature 는 안의 geometry 로 저장된다. 수정 전에는 ST_GeomFromGeoJSON 이
    // Feature 를 "invalid GeoJson representation" 으로 거부해 INSERT 에서 잡 전체가 실패했다.
    String tableName = "process_geom_feature";
    Long datasetId = createGeometryDataset(tableName);
    String rows =
        "서울,\"{\"\"type\"\":\"\"Feature\"\",\"\"properties\"\":{},"
            + "\"\"geometry\"\":{\"\"type\"\":\"\"Point\"\",\"\"coordinates\"\":[126.97,37.56]}}\"\n"
            + "부산,\"{\"\"type\"\":\"\"Point\"\",\"\"coordinates\"\":[129,35.1]}\"\n";
    runImport("geom-feature-job", datasetId, writeGeometryCsv(rows), "APPEND");

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    assertThat(geometries(tableName))
        .containsEntry("서울", "POINT(126.97 37.56)")
        .containsEntry("부산", "POINT(129 35.1)")
        .hasSize(2);
  }

  @Test
  void duplicateHeader_jobFailsWithKoreanHeaderMessage_noRowsInserted() throws Exception {
    // WD-205: 헤더에 같은 이름(name)이 두 번 있는 파일을 바로 임포트 잡으로 넘기면(미리보기를 거치지 않는 API/AI 경로)
    // 잡 실패 메시지가 일반 문구가 아니라 파서의 한국어 헤더 오류 문구 그대로여야 하고, 한 행도 적재되지 않아야 한다.
    String tableName = "process_dup_header_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path csv = Files.createTempFile(tempDir, "process-dup-header-", ".csv");
    Files.writeString(csv, "name,name,amount\n서울,부산,1\n", StandardCharsets.UTF_8);

    dataImportService.processImport(
        "process-dup-header-job-id",
        datasetId,
        csv.toString(),
        "",
        "",
        "dup_header.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    assertThat(countRows(tableName)).isZero();
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("process-dup-header-job-id"), msg.capture());
    assertThat(msg.getValue())
        .isEqualTo("파일에 같은 이름의 열이 있습니다: name (1·2번째 열). 열 이름을 고친 뒤 다시 올려 주세요.");
  }

  @Test
  void headerNameTooLong_jobFailsWithKoreanHeaderMessage_noRowsInserted() throws Exception {
    // WD-612: 미리보기를 거치지 않고 바로 임포트 잡으로 넘어온 파일도 미리보기·사전 검증과 같은 헤더 크기 상한으로 거절해야 한다.
    // 잡 실패 사유는 파서의 한국어 헤더 오류 문구 그대로이고, 한 행도 적재되지 않아야 한다.
    String tableName = "process_long_header_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path csv = Files.createTempFile(tempDir, "process-long-header-", ".csv");
    String longName = "n".repeat(ImportFileLimits.MAX_HEADER_NAME_LENGTH + 1);
    Files.writeString(csv, "name,amount," + longName + "\n서울,1,x\n", StandardCharsets.UTF_8);

    dataImportService.processImport(
        "process-long-header-job-id",
        datasetId,
        csv.toString(),
        "",
        "",
        "long_header.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    assertThat(countRows(tableName)).isZero();
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService)
        .failJob(Mockito.eq("process-long-header-job-id"), msg.capture());
    assertThat(msg.getValue())
        .isEqualTo("열 이름이 너무 깁니다: 3번째 열(501자) (최대 500자). 열 이름을 줄인 뒤 다시 올려 주세요.");
  }

  @Test
  void twoBlankHeaders_mappedBlankColumn_jobFailsInKorean_noRowsInserted() throws Exception {
    // WD-369: 빈 이름 열이 둘인 파일에서 빈 열을 매핑한 채 잡으로 바로 들어와도(시작 요청 검사를 거치지 않은 경로) 마지막 빈 열 값이
    // 조용히 저장되지 않고, 잡이 한국어 사유로 실패해야 한다.
    String tableName = "process_blank_header_dataset";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path csv = Files.createTempFile(tempDir, "process-blank-header-", ".csv");
    Files.writeString(csv, ",,amount\n서울,부산,1\n", StandardCharsets.UTF_8);
    Path mappings = Files.createTempFile(tempDir, "process-blank-mappings-", ".json");
    Files.writeString(
        mappings,
        "[{\"fileColumn\":\"\",\"datasetColumn\":\"name\"},"
            + "{\"fileColumn\":\"\",\"datasetColumn\":null},"
            + "{\"fileColumn\":\"amount\",\"datasetColumn\":\"amount\"}]",
        StandardCharsets.UTF_8);

    dataImportService.processImport(
        "process-blank-header-job-id",
        datasetId,
        csv.toString(),
        mappings.toString(),
        "",
        "blank_header.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    assertThat(countRows(tableName)).isZero();
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService)
        .failJob(Mockito.eq("process-blank-header-job-id"), msg.capture());
    assertThat(msg.getValue())
        .isEqualTo("이름이 비어 있는 열이 2개라 어느 열을 가져올지 구분할 수 없습니다 (1·2번째 열). 열 이름을 넣은 뒤 다시 올려 주세요.");
  }

  // ---- WD-246: 일·월이 앞에 오는 날짜를 열 단위로 한 가지 순서로 해석 ----

  private Long createDateDataset(String tableName) {
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Date Order Import " + tableName,
                tableName,
                "WD-246 날짜 순서 회귀",
                null,
                "TABLE",
                "SOURCE",
                List.of(
                    new DatasetColumnRequest("name", "Name", "TEXT", null, false, false, null),
                    new DatasetColumnRequest("dt", "Dt", "DATE", null, true, false, null)),
                null),
            testUserId);
    return dataset.id();
  }

  private Path writeDateCsv(List<String> dates) throws Exception {
    StringBuilder csv = new StringBuilder("name,dt\n");
    for (int i = 0; i < dates.size(); i++) {
      csv.append("r").append(i + 1).append(",").append(dates.get(i)).append("\n");
    }
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
    Files.createDirectories(tempDir);
    Path tempFile = Files.createTempFile(tempDir, "process-date-", ".csv");
    Files.writeString(tempFile, csv.toString(), StandardCharsets.UTF_8);
    return tempFile;
  }

  private void runImport(String jobId, Long datasetId, Path csv) throws Exception {
    dataImportService.processImport(
        jobId,
        datasetId,
        csv.toString(),
        "",
        "",
        "dates.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);
  }

  @Test
  void dateColumn_monthFirstEvidenceAfterFirstBatch_storesEarlierAmbiguousRowsMonthFirst()
      throws Exception {
    // 앞 2500행(첫 배치 2000행 + 사전검증 샘플 200행 모두 포함)은 01/02/2026 처럼 모호하고, 2501행에서야 월/일 근거(01/13/2026)가
    // 나온다. Pass1 이 정한 월/일 순서를 Pass2 가 공유해야 앞 행들도 1월 2일로 저장된다 — 공유하지 않으면 2월 1일로 조용히 저장된다.
    String tableName = "process_date_month_first";
    Long datasetId = createDateDataset(tableName);
    List<String> dates =
        new java.util.ArrayList<>(java.util.Collections.nCopies(2500, "01/02/2026"));
    dates.add("01/13/2026");
    runImport("process-date-mdy-job-id", datasetId, writeDateCsv(dates));

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    var stored =
        dataDsl.fetch(
            "SELECT dt, count(*) AS n FROM data.\"" + tableName + "\" GROUP BY dt ORDER BY dt");
    assertThat(stored).hasSize(2);
    assertThat(stored.get(0).get("dt", java.time.LocalDate.class))
        .isEqualTo(java.time.LocalDate.of(2026, 1, 2));
    assertThat(stored.get(0).get("n", Long.class)).isEqualTo(2500L);
    assertThat(stored.get(1).get("dt", java.time.LocalDate.class))
        .isEqualTo(java.time.LocalDate.of(2026, 1, 13));
  }

  @Test
  void dateColumn_mixedDayFirstAndMonthFirst_failsJobInKorean_noRowsInserted() throws Exception {
    // WD-237 t2 재현(31/12 일/월 + 12/31 월/일) — 예전엔 COMPLETED 로 행마다 다른 순서로 저장됐다
    String tableName = "process_date_mixed";
    Long datasetId = createDateDataset(tableName);
    runImport(
        "process-date-mixed-job-id",
        datasetId,
        writeDateCsv(List.of("31/12/2026", "01/02/2026", "12/31/2026")));

    assertThat(countRows(tableName)).isZero();
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("process-date-mixed-job-id"), msg.capture());
    assertThat(msg.getValue())
        .startsWith("검증 실패로 한 행도 적재되지 않았습니다 (오류 1건)")
        // 컬럼은 표시명(Dt)으로 가리킨다(WD-1983)
        .contains("3행 'Dt' 컬럼 - 같은 열에 일/월/연도와 월/일/연도 형식이 섞여 있습니다")
        .contains("31/12/2026(1행, 일/월/연도)");
  }

  // ---------------------------------------------------------------------
  // 시트 고르기 (WD-253) — 임포트 잡이 미리보기에서 고른 시트를 그대로 읽는다
  // ---------------------------------------------------------------------

  @Autowired private tools.jackson.databind.ObjectMapper objectMapper;

  /** 숨긴 첫 시트 「숨김」(h 1행)과 보이는 「데이터」(d1·d2 2행)로 된 xlsx 를 임시 파일로 쓴다. */
  private Path writeHiddenFirstXlsx() throws Exception {
    try (org.apache.poi.xssf.usermodel.XSSFWorkbook wb =
            new org.apache.poi.xssf.usermodel.XSSFWorkbook();
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
      var hidden = wb.createSheet("숨김");
      hidden.createRow(0).createCell(0).setCellValue("name");
      hidden.getRow(0).createCell(1).setCellValue("amount");
      hidden.createRow(1).createCell(0).setCellValue("h");
      hidden.getRow(1).createCell(1).setCellValue(1);
      var data = wb.createSheet("데이터");
      data.createRow(0).createCell(0).setCellValue("name");
      data.getRow(0).createCell(1).setCellValue("amount");
      data.createRow(1).createCell(0).setCellValue("d1");
      data.getRow(1).createCell(1).setCellValue(10);
      data.createRow(2).createCell(0).setCellValue("d2");
      data.getRow(2).createCell(1).setCellValue(20);
      hidden.setSelected(false);
      wb.setActiveSheet(1);
      wb.setSelectedTab(1);
      wb.setSheetHidden(0, true);
      wb.write(out);
      Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-test");
      Files.createDirectories(tempDir);
      Path file = Files.createTempFile(tempDir, "process-sheets-", ".xlsx");
      Files.write(file, out.toByteArray());
      return file;
    }
  }

  /** importFile 처럼 ParseOptions 를 ObjectMapper 로 JSON 파일에 써서 잡에 넘긴다 — 직렬화 왕복까지 검증한다. */
  private Path writeParseOptions(com.smartfirehub.dataimport.dto.ParseOptions opts)
      throws Exception {
    Path file =
        Files.createTempFile(
            Path.of(System.getProperty("java.io.tmpdir"), "firehub-test"), "parseopts-", ".json");
    Files.writeString(file, objectMapper.writeValueAsString(opts));
    return file;
  }

  private void runXlsxImport(String jobId, Long datasetId, Path xlsx, String parseOptsPath)
      throws Exception {
    dataImportService.processImport(
        jobId,
        datasetId,
        xlsx.toString(),
        "",
        parseOptsPath,
        "sheets.xlsx",
        Files.size(xlsx),
        "XLSX",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);
  }

  private List<String> storedNames(String tableName) {
    return dataDsl
        .fetch("SELECT name FROM data.\"" + tableName + "\" ORDER BY name")
        .getValues("name", String.class);
  }

  @Test
  void xlsx_defaultImportsFirstVisibleSheet_notHiddenFirstSheet() throws Exception {
    String tableName = "process_sheet_default";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    runXlsxImport("process-sheet-default", datasetId, writeHiddenFirstXlsx(), "");

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    assertThat(storedNames(tableName)).containsExactly("d1", "d2");
  }

  @Test
  void xlsx_selectedSheetFromParseOptions_isImported() throws Exception {
    String tableName = "process_sheet_selected";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path opts =
        writeParseOptions(
            new com.smartfirehub.dataimport.dto.ParseOptions(",", "AUTO", true, 0, "숨김"));
    runXlsxImport("process-sheet-selected", datasetId, writeHiddenFirstXlsx(), opts.toString());

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    assertThat(storedNames(tableName)).containsExactly("h");
  }

  @Test
  void xlsx_unknownSheet_failsJobWithKoreanMessage_noRowsInserted() throws Exception {
    String tableName = "process_sheet_unknown";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path opts =
        writeParseOptions(
            new com.smartfirehub.dataimport.dto.ParseOptions(",", "AUTO", true, 0, "없음"));
    runXlsxImport("process-sheet-unknown", datasetId, writeHiddenFirstXlsx(), opts.toString());

    assertThat(countRows(tableName)).isZero();
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("process-sheet-unknown"), msg.capture());
    assertThat(msg.getValue()).isEqualTo("'없음' 시트를 찾을 수 없습니다. 파일에 있는 시트: 숨김(숨김), 데이터");
  }

  /**
   * 잡이 파싱 옵션 파일을 읽지 못하면(깨진 JSON·사라진 파일) 기본값으로 이어 가지 않고 한국어 사유로 실패해야 한다 — 기본값으로 읽으면 사용자가 고른 시트 대신 첫
   * 번째 보이는 시트가 조용히 적재된다(코드 리뷰 반영). 실패는 감사 로그에도 남는다.
   */
  @Test
  void unreadableParseOptions_failsJobInKorean_insteadOfDefaults() throws Exception {
    String tableName = "process_sheet_badopts";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path badOpts =
        Files.createTempFile(
            Path.of(System.getProperty("java.io.tmpdir"), "firehub-test"), "parseopts-", ".json");
    Files.writeString(badOpts, "{not json");
    runXlsxImport("process-sheet-badopts", datasetId, writeHiddenFirstXlsx(), badOpts.toString());

    assertThat(countRows(tableName)).isZero();
    ArgumentCaptor<String> msg = ArgumentCaptor.forClass(String.class);
    Mockito.verify(asyncJobService).failJob(Mockito.eq("process-sheet-badopts"), msg.capture());
    assertThat(msg.getValue()).isEqualTo(DataImportService.PARSE_OPTIONS_UNREADABLE);
    assertThat(
            dsl.fetchValue(
                "SELECT result FROM audit_log WHERE resource_id = ? AND action_type ="
                    + " 'IMPORT' ORDER BY id DESC LIMIT 1",
                String.valueOf(datasetId)))
        .hasToString("FAILURE");

    // 옵션 파일 자체가 없을 때도 같다
    Mockito.clearInvocations(asyncJobService);
    Path missing = badOpts.resolveSibling("missing-" + System.nanoTime() + ".json");
    runXlsxImport(
        "process-sheet-missingopts", datasetId, writeHiddenFirstXlsx(), missing.toString());
    Mockito.verify(asyncJobService)
        .failJob("process-sheet-missingopts", DataImportService.PARSE_OPTIONS_UNREADABLE);
    assertThat(countRows(tableName)).isZero();
  }

  /**
   * 검증 단계에 들어선 뒤 데이터셋이 지워지면 적재 단계와 같은 「삭제되어…」 안내로 잡이 실패해야 한다(WD-677). 예전에는 검증 단계의 데이터셋 재조회가 인자 없는
   * orElseThrow() 라 NoSuchElementException 이 범용 「관리자에게 문의」 문구로 떨어졌다. 「VALIDATING」 진행률 갱신 시점에 데이터셋을
   * 지워 실제 경합을 재현한다.
   */
  @Test
  void datasetDeletedDuringValidation_failsJobWithDatasetGoneMessage() throws Exception {
    String jobId = "process-gone-validating";
    Long datasetId = createDatasetWithBigintColumn("process_gone_validating");
    Path csv = writeCsv(10, -1);
    AtomicBoolean deleted = new AtomicBoolean();
    Mockito.doAnswer(
            inv -> {
              // 검증 단계 첫 진행률 갱신에서 한 번만 데이터셋을 지운다 — 사용자가 임포트 도중 삭제한 상황.
              if (deleted.compareAndSet(false, true)) {
                datasetService.deleteDataset(datasetId);
              }
              return inv.callRealMethod();
            })
        .when(asyncJobService)
        .updateProgress(
            Mockito.eq(jobId),
            Mockito.eq("VALIDATING"),
            Mockito.anyInt(),
            Mockito.anyString(),
            Mockito.anyMap());

    runImport(jobId, datasetId, csv, "APPEND");

    assertThat(deleted).isTrue();
    Mockito.verify(asyncJobService).failJob(jobId, DataImportService.DATASET_GONE_MESSAGE);
  }

  /** 잡이 집히기 전에 데이터셋이 지워진 경우도 같은 「삭제되어…」 안내로 실패해야 한다(WD-677). */
  @Test
  void datasetDeletedBeforeJobStarts_failsJobWithDatasetGoneMessage() throws Exception {
    String jobId = "process-gone-before-start";
    Long datasetId = createDatasetWithBigintColumn("process_gone_before_start");
    Path csv = writeCsv(10, -1);
    datasetService.deleteDataset(datasetId);

    runImport(jobId, datasetId, csv, "APPEND");

    Mockito.verify(asyncJobService).failJob(jobId, DataImportService.DATASET_GONE_MESSAGE);
  }

  /**
   * 잡 페이로드로 바로 들어온 매핑 파일에 null 항목이 있으면(시작 요청을 거치지 않은 경로) NPE 범용 문구가 아니라 매핑 규칙의 한국어 문구로 실패하고 아무 행도
   * 넣지 않아야 한다(WD-608).
   */
  @Test
  void mappingsFileWithNullElement_failsJobWithIncompleteMappingMessage() throws Exception {
    String jobId = "process-null-mapping";
    String tableName = "process_null_mapping";
    Long datasetId = createDatasetWithBigintColumn(tableName);
    Path csv = writeCsv(10, -1);
    Path mappingsFile = Files.createTempFile(csv.getParent(), "mappings-", ".json");
    Files.writeString(mappingsFile, "[{\"fileColumn\":\"name\",\"datasetColumn\":\"name\"}, null]");

    dataImportService.processImport(
        jobId,
        datasetId,
        csv.toString(),
        mappingsFile.toString(),
        "",
        "process_null_mapping.csv",
        Files.size(csv),
        "CSV",
        testUserId,
        "Test User",
        "",
        "",
        "APPEND",
        1L);

    Mockito.verify(asyncJobService).failJob(jobId, ColumnMappingEntry.INCOMPLETE_MAPPING_MESSAGE);
    assertThat(countRows(tableName)).isZero();
  }

  // ---- WD-1941: 파일에서 데이터셋으로 들어갈 열이 하나도 없는 임포트 ----

  /** null 허용 name(TEXT)·cnt(INTEGER) 데이터셋을 만들고 기존 행 3개를 APPEND 로 넣어 둔다. */
  private Long createSeededNameCntDataset(String tableName, boolean namePrimaryKey)
      throws Exception {
    Long datasetId =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "No Matching Column " + tableName,
                    tableName,
                    "WD-1941 맞는 열 없음 회귀",
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        new DatasetColumnRequest(
                            "name",
                            "Name",
                            "TEXT",
                            null,
                            !namePrimaryKey,
                            false,
                            null,
                            namePrimaryKey),
                        new DatasetColumnRequest("cnt", "Cnt", "INTEGER", null, true, false, null)),
                    null),
                testUserId)
            .id();
    runImport(tableName + "-seed", datasetId, writeRawCsv("name,cnt\na,1\nb,2\nc,3\n"), "APPEND");
    assertThat(countRows(tableName)).isEqualTo(3);
    return datasetId;
  }

  /** 잡이 주어진 사유로 실패했고 기존 행 3개가 그대로인지 본다. */
  private void assertFailedAndRowsKept(String jobId, String tableName, String reason) {
    assertThat(countRows(tableName)).isEqualTo(3);
    Mockito.verify(asyncJobService).failJob(jobId, reason);
  }

  /** 매핑 JSON 을 임포트 잡에 넘길 임시 파일로 쓰고 그 경로를 돌려준다. */
  private String writeMappings(Path csv, String json) throws Exception {
    Path mappings = Files.createTempFile(csv.getParent(), "mappings-", ".json");
    Files.writeString(mappings, json);
    return mappings.toString();
  }

  /** WD-1941 원 사례: 매핑 없는 REPLACE 에서 이름이 하나도 안 맞으면 기존 행을 지우지 않는다. */
  @Test
  void noMatchingColumn_replaceWithoutMappings_failsJobAndKeepsRows() throws Exception {
    String tableName = "process_nomatch_replace";
    Long datasetId = createSeededNameCntDataset(tableName, false);

    runImport("nomatch-replace", datasetId, writeRawCsv("x,y\n1,2\n"), "REPLACE");

    assertFailedAndRowsKept("nomatch-replace", tableName, DataImportService.NO_IMPORTABLE_COLUMN);
  }

  /** 이름은 맞지만 모두 「가져오지 않음」으로 매핑한 REPLACE 도 기존 행을 지우지 않는다. */
  @Test
  void noMatchingColumn_replaceWithAllUnmapped_failsJobAndKeepsRows() throws Exception {
    String tableName = "process_nomatch_unmapped";
    Long datasetId = createSeededNameCntDataset(tableName, false);
    Path csv = writeRawCsv("name,cnt\nz,9\n");
    String mappings =
        writeMappings(
            csv,
            "[{\"fileColumn\":\"name\",\"datasetColumn\":null},"
                + "{\"fileColumn\":\"cnt\",\"datasetColumn\":null}]");

    runImport("nomatch-unmapped", datasetId, csv, mappings, "REPLACE");

    assertFailedAndRowsKept("nomatch-unmapped", tableName, DataImportService.NO_IMPORTABLE_COLUMN);
  }

  /** PK 데이터셋도 필수 값 오류가 아니라 「맞는 열 없음」 사유로 끝나야 한다. */
  @Test
  void noMatchingColumn_replaceWithPrimaryKey_failsJobAndKeepsRows() throws Exception {
    String tableName = "process_nomatch_pk";
    Long datasetId = createSeededNameCntDataset(tableName, true);

    runImport("nomatch-pk", datasetId, writeRawCsv("x,y\n1,2\n"), "REPLACE");

    assertFailedAndRowsKept("nomatch-pk", tableName, DataImportService.NO_IMPORTABLE_COLUMN);
  }

  /**
   * WD-1941 리뷰 후속: 열 이름은 맞지만(name) 그 값이 모든 행에서 비어 있으면(빈 칸·공백·전각 공백·NBSP·따옴표만 든 칸), 어느 모드든 기존 행을
   * 지우거나 빈 행을 더하지 않고 실패로 끝난다. zzz 의 값은 데이터셋에 들어가지 않으므로 세지 않는다.
   */
  @ParameterizedTest
  @ValueSource(strings = {"REPLACE", "APPEND"})
  void allImportableValuesBlank_failsJobAndKeepsRows(String mode) throws Exception {
    String tableName = "process_blankvalues_" + mode.toLowerCase(Locale.ROOT);
    Long datasetId = createSeededNameCntDataset(tableName, false);

    runImport(
        tableName,
        datasetId,
        writeRawCsv("name,zzz\n,1\n ,2\n'',3\n' ',4\n\u3000,5\n\u00A0,6\n"),
        mode);

    assertFailedAndRowsKept(tableName, tableName, DataImportService.NO_IMPORTABLE_VALUE);
  }

  /** WD-1941 리뷰 후속: 매핑 경로도 같다 — 연결된 열의 값이 모두 비면 기존 행을 지우지 않는다. */
  @Test
  void allImportableValuesBlank_withMappings_failsJobAndKeepsRows() throws Exception {
    String tableName = "process_blankvalues_mapped";
    Long datasetId = createSeededNameCntDataset(tableName, false);
    Path csv = writeRawCsv("a,b\n,1\n,2\n");
    String mappings = writeMappings(csv, "[{\"fileColumn\":\"a\",\"datasetColumn\":\"name\"}]");

    runImport("blankvalues-mapped", datasetId, csv, mappings, "REPLACE");

    assertFailedAndRowsKept("blankvalues-mapped", tableName, DataImportService.NO_IMPORTABLE_VALUE);
  }

  /** WD-1941 리뷰 후속: 값이 하나라도 있으면 배치 경계 뒤의 마지막 행이어도 전과 같이 교체한다. */
  @Test
  void singleValueAfterFirstBatch_replaceSucceeds() throws Exception {
    String tableName = "process_blankvalues_last";
    Long datasetId = createSeededNameCntDataset(tableName, false);
    String csv = "name,zzz\n" + ",1\n".repeat(DataImportService.BATCH_SIZE) + "z,1\n";

    runImport("blankvalues-last", datasetId, writeRawCsv(csv), "REPLACE");

    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
    assertThat(countRows(tableName)).isEqualTo(DataImportService.BATCH_SIZE + 1);
  }

  /** APPEND 는 기존 행을 지우지 않지만 빈 행을 더하지도 않아야 한다. */
  @Test
  void noMatchingColumn_append_insertsNothing() throws Exception {
    String tableName = "process_nomatch_append";
    Long datasetId = createSeededNameCntDataset(tableName, false);

    runImport("nomatch-append", datasetId, writeRawCsv("x,y\n1,2\n"), "APPEND");

    assertFailedAndRowsKept("nomatch-append", tableName, DataImportService.NO_IMPORTABLE_COLUMN);
  }

  /** 일부 열만 맞는 파일은 지금처럼 받는다 — 거절 규칙이 넓어지지 않게 고정한다. */
  @Test
  void oneMatchingColumn_replace_succeeds() throws Exception {
    String tableName = "process_onematch_replace";
    Long datasetId = createSeededNameCntDataset(tableName, false);

    runImport("onematch-replace", datasetId, writeRawCsv("name,zzz\nz,9\n"), "REPLACE");

    assertThat(countRows(tableName)).isEqualTo(1);
    // 남은 한 행은 기존 행이 아니라 파일에서 가져온 행이어야 한다.
    assertThat(
            dataDsl.fetchValue(
                "SELECT name FROM " + org.jooq.impl.DSL.name("data", tableName).toString()))
        .isEqualTo("z");
    Mockito.verify(asyncJobService, Mockito.never())
        .failJob(Mockito.anyString(), Mockito.anyString());
  }
}
