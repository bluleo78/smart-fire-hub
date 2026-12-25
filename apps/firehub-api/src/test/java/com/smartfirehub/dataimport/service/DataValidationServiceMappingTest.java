package com.smartfirehub.dataimport.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataimport.dto.ColumnMappingEntry;
import com.smartfirehub.dataimport.dto.ValidationErrorDetail;
import com.smartfirehub.dataimport.service.DataValidationService.PkValidationResult;
import com.smartfirehub.dataimport.service.DataValidationService.ValidationResultWithDetails;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * DataValidationService 추가 단위 테스트 — 기존 테스트에서 누락된 분기 커버. - validateWithMapping (컬럼 매핑 포함 검증) -
 * validatePrimaryKeys (PK 중복/빈값 검사) - convertValue GEOMETRY 타입 pass-through - convertValue unknown
 * type 예외 - 따옴표 한 쪽만 있는 strip 분기 - DATE 다양한 포맷 (yyyy/MM/dd, dd-MM-yyyy, MM/dd/yyyy) - TIMESTAMP 다양한
 * 포맷 (yyyy/MM/dd HH:mm:ss, dd-MM-yyyy HH:mm:ss, yyyyMMddHHmmss)
 */
class DataValidationServiceMappingTest {

  private DataValidationService service;

  /** DatasetColumnResponse 생성 헬퍼 */
  private static DatasetColumnResponse col(String name, String dataType, boolean isNullable) {
    return new DatasetColumnResponse(
        1L, name, name, dataType, null, isNullable, false, null, 0, false);
  }

  @BeforeEach
  void setUp() {
    // 값 한도 검사는 현재 테넌트 저장소를 본다(WD-659) — 여기서는 PostgreSQL 로 고정한다.
    service = DataValidationServiceTest.serviceFor(DataStoreBackend.POSTGRESQL);
  }

  // -----------------------------------------------------------------------
  // convertValue — GEOMETRY (pass-through)
  // -----------------------------------------------------------------------

  @Test
  void convertValue_geometry_passesThrough() throws Exception {
    String geojson = "{\"type\":\"Point\",\"coordinates\":[127.0,37.5]}";
    Object result = service.convertValue(geojson, "GEOMETRY");
    assertThat(result).isEqualTo(geojson);
  }

  /**
   * WD-201: Feature 는 안의 geometry 만 남긴다 — 행 추가·편집 API 와 같은 규칙(ST_GeomFromGeoJSON 은 Feature 를 못
   * 받는다).
   */
  @Test
  void convertValue_geometryFeature_unwrapsGeometry() throws Exception {
    String feature =
        "{\"type\":\"Feature\",\"properties\":{\"a\":1},"
            + "\"geometry\":{\"type\":\"Point\",\"coordinates\":[127.0,37.50]}}";
    Object result = service.convertValue(feature, "GEOMETRY");
    // 좌표 표기(127.0, 37.50)가 double 반올림 없이 그대로 남는다
    assertThat(result).isEqualTo("{\"type\":\"Point\",\"coordinates\":[127.0,37.50]}");
  }

  /** WD-201: FeatureCollection·WKT 는 임포트 검증 단계에서 한국어 사유로 거부된다(INSERT 에서 원인 없이 실패하지 않게). */
  @Test
  void convertValue_geometryFeatureCollectionOrWkt_rejectedInKorean() {
    assertThatThrownBy(
            () ->
                service.convertValue(
                    "{\"type\":\"FeatureCollection\",\"features\":[]}", "GEOMETRY"))
        .hasMessageContaining("FeatureCollection 은 저장할 수 없습니다");
    // geometry 자리에 Feature 를 겹친 값도 형식 오류로 안내한다
    assertThatThrownBy(
            () ->
                service.convertValue(
                    "{\"type\":\"Feature\",\"geometry\":{\"type\":\"Feature\"}}", "GEOMETRY"))
        .hasMessageStartingWith("GeoJSON 형식이 아닙니다");
    assertThatThrownBy(() -> service.convertValue("POINT(1 2)", "GEOMETRY"))
        .hasMessageStartingWith("GeoJSON 형식이 아닙니다")
        .message()
        .doesNotContain("Unrecognized", "Source");
  }

  /** WD-340: 임포트도 행 추가와 같이 WGS84 범위 밖 좌표(위도 95·경도 400)를 검증 단계에서 거부한다. */
  @Test
  void convertValue_geometryOutOfRange_rejectedInKorean() throws Exception {
    assertThatThrownBy(
            () -> service.convertValue("{\"type\":\"Point\",\"coordinates\":[127,95]}", "GEOMETRY"))
        .hasMessageStartingWith("좌표 범위를 벗어났습니다");
    assertThatThrownBy(
            () -> service.convertValue("{\"type\":\"Point\",\"coordinates\":[400,37]}", "GEOMETRY"))
        .hasMessageStartingWith("좌표 범위를 벗어났습니다");
    // double 범위를 넘는 좌표(1e400)도 예외로 새지 않고 범위 밖으로 거부한다(WD-793 — Jackson 3 asDouble 예외 회귀)
    assertThatThrownBy(
            () ->
                service.convertValue("{\"type\":\"Point\",\"coordinates\":[1e400,0]}", "GEOMETRY"))
        .hasMessageStartingWith("좌표 범위를 벗어났습니다");
    // 숫자가 아닌 좌표는 범위 검사를 피하지 못하게 형식 오류로 거부한다
    assertThatThrownBy(
            () ->
                service.convertValue(
                    "{\"type\":\"Point\",\"coordinates\":[127,\"999\"]}", "GEOMETRY"))
        .hasMessageStartingWith("GeoJSON 형식이 아닙니다");
    // 경계값(북극점)은 그대로 통과한다
    assertThat(service.convertValue("{\"type\":\"Point\",\"coordinates\":[127,90]}", "GEOMETRY"))
        .isEqualTo("{\"type\":\"Point\",\"coordinates\":[127,90]}");
  }

  // -----------------------------------------------------------------------
  // convertValue — unknown data type
  // -----------------------------------------------------------------------

  @Test
  void convertValue_unknownType_throwsException() {
    assertThatThrownBy(() -> service.convertValue("value", "JSONB"))
        .isInstanceOf(Exception.class)
        .hasMessageContaining("알 수 없는 데이터 타입입니다");
  }

  // -----------------------------------------------------------------------
  // convertValue — 한쪽 따옴표만 있는 경우 (leading quote strip)
  // -----------------------------------------------------------------------

  @Test
  void convertValue_leadingSingleQuoteOnly_stripsLeadingQuote() throws Exception {
    // 앞에만 ' 있고 뒤에는 없는 경우 → leading quote만 제거
    Object result = service.convertValue("'hello", "TEXT");
    assertThat(result).isEqualTo("hello");
  }

  @Test
  void convertValue_leadingDoubleQuoteOnly_stripsLeadingQuote() throws Exception {
    Object result = service.convertValue("\"hello", "TEXT");
    assertThat(result).isEqualTo("hello");
  }

  // -----------------------------------------------------------------------
  // convertValue — DATE 포맷 변형들
  // -----------------------------------------------------------------------

  @Test
  void convertValue_date_slashFormat_yyyy_MM_dd() throws Exception {
    Object result = service.convertValue("2024/03/20", "DATE");
    assertThat(result).isInstanceOf(LocalDate.class).isEqualTo(LocalDate.of(2024, 3, 20));
  }

  @Test
  void convertValue_date_ddDashMMDashyyyy() throws Exception {
    Object result = service.convertValue("20-03-2024", "DATE");
    assertThat(result).isInstanceOf(LocalDate.class).isEqualTo(LocalDate.of(2024, 3, 20));
  }

  @Test
  void convertValue_date_MMSlashddSlashyyyy() throws Exception {
    // MM/dd/yyyy 포맷
    Object result = service.convertValue("03/20/2024", "DATE");
    assertThat(result).isInstanceOf(LocalDate.class).isEqualTo(LocalDate.of(2024, 3, 20));
  }

  @Test
  void convertValue_date_yyyyMMdd_compact() throws Exception {
    // 구분자 없는 8자리 yyyyMMdd 포맷(예: 20200316) — 공공/레거시 CSV 대응
    Object result = service.convertValue("20200316", "DATE");
    assertThat(result).isInstanceOf(LocalDate.class).isEqualTo(LocalDate.of(2020, 3, 16));
  }

  // -----------------------------------------------------------------------
  // convertValue — TIMESTAMP 포맷 변형들
  // -----------------------------------------------------------------------

  @Test
  void convertValue_timestamp_yyyySlashMMSlashdd_HHmmss() throws Exception {
    Object result = service.convertValue("2024/03/20 10:30:00", "TIMESTAMP");
    assertThat(result)
        .isInstanceOf(LocalDateTime.class)
        .isEqualTo(LocalDateTime.of(2024, 3, 20, 10, 30, 0));
  }

  @Test
  void convertValue_timestamp_ddDashMMDashyyyy_HHmmss() throws Exception {
    Object result = service.convertValue("20-03-2024 10:30:00", "TIMESTAMP");
    assertThat(result)
        .isInstanceOf(LocalDateTime.class)
        .isEqualTo(LocalDateTime.of(2024, 3, 20, 10, 30, 0));
  }

  @Test
  void convertValue_timestamp_ddSlashMMSlashyyyy_HHmmss() throws Exception {
    Object result = service.convertValue("20/03/2024 10:30:00", "TIMESTAMP");
    assertThat(result)
        .isInstanceOf(LocalDateTime.class)
        .isEqualTo(LocalDateTime.of(2024, 3, 20, 10, 30, 0));
  }

  @Test
  void convertValue_timestamp_yyyyMMddHHmmss_compact() throws Exception {
    Object result = service.convertValue("20240320103000", "TIMESTAMP");
    assertThat(result)
        .isInstanceOf(LocalDateTime.class)
        .isEqualTo(LocalDateTime.of(2024, 3, 20, 10, 30, 0));
  }

  // -----------------------------------------------------------------------
  // validateWithMapping — 정상 매핑
  // -----------------------------------------------------------------------

  @Test
  void validateWithMapping_validRows_mapsCorrectly() {
    List<DatasetColumnResponse> columns =
        List.of(col("age", "INTEGER", false), col("name", "TEXT", true));

    // 파일 컬럼명이 다를 때 매핑
    List<ColumnMappingEntry> mappings =
        List.of(new ColumnMappingEntry("나이", "age"), new ColumnMappingEntry("이름", "name"));

    List<Map<String, String>> rows =
        List.of(Map.of("나이", "30", "이름", "홍길동"), Map.of("나이", "25", "이름", "김철수"));

    ValidationResultWithDetails result = service.validateWithMapping(rows, columns, mappings);

    assertThat(result.totalRows()).isEqualTo(2);
    assertThat(result.validCount()).isEqualTo(2);
    assertThat(result.errorCount()).isEqualTo(0);
    assertThat(result.validRows()).hasSize(2);
  }

  @Test
  void validateWithMapping_requiredFieldEmpty_recordsError() {
    List<DatasetColumnResponse> columns = List.of(col("age", "INTEGER", false));

    List<ColumnMappingEntry> mappings = List.of(new ColumnMappingEntry("나이", "age"));

    List<Map<String, String>> rows = List.of(Map.of("나이", ""));

    ValidationResultWithDetails result = service.validateWithMapping(rows, columns, mappings);

    assertThat(result.validCount()).isEqualTo(0);
    assertThat(result.errorCount()).isEqualTo(1);

    ValidationErrorDetail error = result.errors().get(0);
    assertThat(error.columnName()).isEqualTo("age");
    assertThat(error.error()).contains("필수 값이 비어 있습니다");
  }

  @Test
  void validateWithMapping_invalidType_recordsError() {
    List<DatasetColumnResponse> columns = List.of(col("score", "INTEGER", false));

    List<ColumnMappingEntry> mappings = List.of(new ColumnMappingEntry("점수", "score"));

    List<Map<String, String>> rows = List.of(Map.of("점수", "not_a_number"));

    ValidationResultWithDetails result = service.validateWithMapping(rows, columns, mappings);

    assertThat(result.validCount()).isEqualTo(0);
    assertThat(result.errorCount()).isEqualTo(1);
    assertThat(result.errors().get(0).error()).contains("정수 형식이 아닙니다");
  }

  @Test
  void validateWithMapping_nullableEmptyField_addsNull() {
    List<DatasetColumnResponse> columns = List.of(col("remark", "TEXT", true));

    List<ColumnMappingEntry> mappings = List.of(new ColumnMappingEntry("비고", "remark"));

    // nullable 필드가 비어있으면 null 추가 후 에러 없이 통과
    List<Map<String, String>> rows = List.of(Map.of("비고", ""));

    ValidationResultWithDetails result = service.validateWithMapping(rows, columns, mappings);

    assertThat(result.validCount()).isEqualTo(1);
    assertThat(result.errorCount()).isEqualTo(0);
  }

  @Test
  void validateWithMapping_nullMapping_skipsUnmappedColumn() {
    // datasetColumn이 null인 매핑 항목은 무시되어야 한다
    List<DatasetColumnResponse> columns = List.of(col("name", "TEXT", true));

    List<ColumnMappingEntry> mappings =
        List.of(
            new ColumnMappingEntry("이름", "name"),
            new ColumnMappingEntry("무시컬럼", null)); // datasetColumn = null → 무시

    List<Map<String, String>> rows = List.of(Map.of("이름", "홍길동", "무시컬럼", "값"));

    ValidationResultWithDetails result = service.validateWithMapping(rows, columns, mappings);

    assertThat(result.validCount()).isEqualTo(1);
  }

  // -----------------------------------------------------------------------
  // validateWithMapping — rowIndexBase 오버로드 (배치 검증 전역 행 번호 오프셋)
  // -----------------------------------------------------------------------

  @Test
  void validateWithMapping_withRowIndexBase_offsetsErrorRowIndex() {
    List<DatasetColumnResponse> columns = List.of(col("age", "INTEGER", false));
    List<ColumnMappingEntry> mappings = List.of(new ColumnMappingEntry("나이", "age"));

    // 내부 인덱스 1(1-based)인 첫 행이 invalid → base=500이면 전역 rowIndex는 501
    List<Map<String, String>> rows = List.of(Map.of("나이", "not_a_number"));

    ValidationResultWithDetails result = service.validateWithMapping(rows, columns, mappings, 500);

    assertThat(result.errorCount()).isEqualTo(1);
    assertThat(result.errors().get(0).rowNumber()).isEqualTo(501);
    assertThat(result.totalRows()).isEqualTo(1);
  }

  @Test
  void validateWithMapping_noRowIndexBaseArg_delegatesToZeroBaseAndPreservesBehavior() {
    List<DatasetColumnResponse> columns = List.of(col("age", "INTEGER", false));
    List<ColumnMappingEntry> mappings = List.of(new ColumnMappingEntry("나이", "age"));

    List<Map<String, String>> rows = List.of(Map.of("나이", "not_a_number"));

    ValidationResultWithDetails withoutBase = service.validateWithMapping(rows, columns, mappings);
    ValidationResultWithDetails withZeroBase =
        service.validateWithMapping(rows, columns, mappings, 0);

    assertThat(withoutBase.errors().get(0).rowNumber()).isEqualTo(1);
    assertThat(withoutBase.errors()).isEqualTo(withZeroBase.errors());
  }

  // -----------------------------------------------------------------------
  // toRows — Pass1(검증)과 Pass2(삽입)가 동일한 값 변환을 사용하는지 확인하는 정합성 테스트
  // (Task2 핵심 위험 3: 두 벌로 갈라지면 "검증 통과 == 값 변환 성공"이 어긋나는 버그가 생긴다).
  // -----------------------------------------------------------------------

  @Test
  void toRows_withMapping_matchesValidateWithMappingValidRows() {
    List<DatasetColumnResponse> columns =
        List.of(col("name", "TEXT", false), col("age", "INTEGER", true));
    List<ColumnMappingEntry> mappings =
        List.of(new ColumnMappingEntry("이름", "name"), new ColumnMappingEntry("나이", "age"));
    List<Map<String, String>> rows =
        List.of(
            Map.of("이름", "Alice", "나이", "30"),
            Map.of("이름", "Bob", "나이", "25"),
            Map.of("이름", "Carol", "나이", ""));

    ValidationResultWithDetails vr = service.validateWithMapping(rows, columns, mappings);
    List<List<Object>> converted = service.toRows(rows, columns, mappings);

    // 전량 유효한 배치이므로 toRows()의 원소별 결과가 검증 결과의 validRows()와 정확히 같아야 한다.
    assertThat(vr.errorCount()).isZero();
    assertThat(converted).isEqualTo(vr.validRows());
  }

  @Test
  void toRows_withoutMapping_matchesValidateValidRows() {
    List<DatasetColumnResponse> columns =
        List.of(
            col("name", "TEXT", false), col("age", "INTEGER", true), col("score", "DECIMAL", true));
    List<Map<String, String>> rows =
        List.of(
            Map.of("name", "Alice", "age", "30", "score", "88.5"),
            Map.of("name", "Bob", "age", "25", "score", "91.2"));

    ValidationResultWithDetails vr = service.validate(rows, columns);
    List<List<Object>> converted = service.toRows(rows, columns, null);

    assertThat(vr.errorCount()).isZero();
    assertThat(vr.validRows()).hasSize(2);
    assertThat(converted).isEqualTo(vr.validRows());
  }

  /**
   * 매핑 없는 경로에서 필수값 누락/타입 변환 실패가 있는 잘못된 행은 validate()가 에러로 기록하고 유효 행에서 제외해야 한다. validate()와
   * toRows/validateWithMapping이 동일한 convertRowOrNull을 공유하는지 회귀 확인하는 테스트.
   */
  @Test
  void validate_withoutMapping_invalidRow_recordsErrorAndExcludesRow() {
    List<DatasetColumnResponse> columns =
        List.of(col("name", "TEXT", false), col("age", "INTEGER", true));
    List<Map<String, String>> rows =
        List.of(
            Map.of("name", "Alice", "age", "30"), // valid
            Map.of("name", "", "age", "25"), // 필수값(name) 누락
            Map.of("name", "Carl", "age", "not-a-number")); // 타입 변환 실패

    ValidationResultWithDetails vr = service.validate(rows, columns);

    assertThat(vr.validRows()).hasSize(1);
    assertThat(vr.errorCount()).isEqualTo(2);
    assertThat(DataValidationService.summaryOf(vr.errors().get(0)))
        .contains("2행")
        .contains("name")
        .contains("필수 값이 비어 있습니다");
    assertThat(DataValidationService.summaryOf(vr.errors().get(1)))
        .contains("3행")
        .contains("age")
        .contains("정수 형식이 아닙니다");
  }

  // -----------------------------------------------------------------------
  // 오류가 가리키는 컬럼 라벨(WD-1983) — columnName 은 내부명 그대로, columnLabel 은 표시명
  // -----------------------------------------------------------------------

  /** 표시명이 내부명과 다른 정수 필수 컬럼. */
  private static final DatasetColumnResponse NUMBER_COLUMN =
      new DatasetColumnResponse(1L, "n", "번호", "INTEGER", null, false, false, null, 0, false);

  @Test
  void validateWithMapping_errorDetail_carriesInternalNameAndDisplayLabel() {
    // 형식 오류(x)와 필수값 누락("") 두 경로 모두 같은 규칙이어야 한다
    for (String value : new String[] {"x", ""}) {
      ValidationResultWithDetails result =
          service.validateWithMapping(
              List.of(Map.of("파일열", value)),
              List.of(NUMBER_COLUMN),
              List.of(new ColumnMappingEntry("파일열", "n")));

      ValidationErrorDetail error = result.errors().get(0);
      assertThat(error.columnName()).isEqualTo("n");
      assertThat(error.columnLabel()).isEqualTo("번호");
    }
  }

  /** 표시명이 같은 컬럼이 둘이면 오류만 보고도 어느 쪽인지 알 수 있어야 한다 — 겹침은 전체 컬럼으로 판정한다. */
  @Test
  void validateWithMapping_duplicateDisplayNames_labelsCarryInternalName() {
    DatasetColumnResponse second =
        new DatasetColumnResponse(2L, "n2", "번호", "INTEGER", null, true, false, null, 1, false);

    ValidationResultWithDetails result =
        service.validateWithMapping(
            List.of(Map.of("a", "x", "b", "y")),
            List.of(NUMBER_COLUMN, second),
            List.of(new ColumnMappingEntry("a", "n"), new ColumnMappingEntry("b", "n2")));

    assertThat(result.errors())
        .extracting(ValidationErrorDetail::columnLabel)
        .containsExactly("번호 (n)", "번호 (n2)");
  }

  @Test
  void validatePrimaryKeys_emptyPkValue_carriesDisplayLabel() {
    PkValidationResult result =
        service.validatePrimaryKeys(List.of(Map.of("n", "")), List.of("n"), List.of(NUMBER_COLUMN));

    ValidationErrorDetail error = result.errors().get(0);
    assertThat(error.columnName()).isEqualTo("n");
    assertThat(error.columnLabel()).isEqualTo("번호");
  }

  // -----------------------------------------------------------------------
  // validatePrimaryKeys — 정상 / PK 빈값 / 중복
  // -----------------------------------------------------------------------

  @Test
  void validatePrimaryKeys_validUniqueKeys_noErrorsOrWarnings() {
    List<Map<String, String>> rows =
        List.of(Map.of("id", "1"), Map.of("id", "2"), Map.of("id", "3"));

    PkValidationResult result = service.validatePrimaryKeys(rows, List.of("id"), List.of());

    assertThat(result.errors()).isEmpty();
    assertThat(result.warnings()).isEmpty();
  }

  @Test
  void validatePrimaryKeys_emptyPkValue_recordsError() {
    List<Map<String, String>> rows = List.of(Map.of("id", ""), Map.of("id", "2"));

    PkValidationResult result = service.validatePrimaryKeys(rows, List.of("id"), List.of());

    assertThat(result.errors()).hasSize(1);
    ValidationErrorDetail err = result.errors().get(0);
    assertThat(err.rowNumber()).isEqualTo(1);
    assertThat(err.columnName()).isEqualTo("id");
    assertThat(err.error()).contains("기본키 컬럼은 비어 있을 수 없습니다");
  }

  @Test
  void validatePrimaryKeys_duplicateKey_recordsWarning() {
    List<Map<String, String>> rows = List.of(Map.of("id", "1"), Map.of("id", "1")); // 중복

    PkValidationResult result = service.validatePrimaryKeys(rows, List.of("id"), List.of());

    assertThat(result.warnings()).hasSize(1);
    assertThat(result.warnings().get(0)).contains("기본키 값 중복");
  }

  @Test
  void validatePrimaryKeys_compositePk_duplicateDetected() {
    // 복합 PK 중복 감지
    List<Map<String, String>> rows =
        List.of(
            Map.of("col_a", "1", "col_b", "X"),
            Map.of("col_a", "1", "col_b", "Y"),
            Map.of("col_a", "1", "col_b", "X")); // 중복

    PkValidationResult result =
        service.validatePrimaryKeys(rows, List.of("col_a", "col_b"), List.of());

    assertThat(result.warnings()).hasSize(1);
    assertThat(result.errors()).isEmpty();
  }

  @Test
  void validatePrimaryKeys_nullPkColumn_recordsError() {
    // row에 PK 컬럼 키 자체가 없는 경우 → null로 처리되어 에러
    List<Map<String, String>> rows = List.of(Map.of("other_col", "value")); // "id" 키 없음

    PkValidationResult result = service.validatePrimaryKeys(rows, List.of("id"), List.of());

    assertThat(result.errors()).hasSize(1);
    assertThat(result.errors().get(0).error()).contains("기본키 컬럼은 비어 있을 수 없습니다");
  }

  // -----------------------------------------------------------------------
  // fillsAnyColumn — 파일에서 데이터셋으로 들어갈 열이 하나라도 있는지(WD-1941)
  // -----------------------------------------------------------------------

  /** fillsAnyColumn 판정에 쓰는 데이터셋 컬럼 — null 허용 name·cnt. */
  private static final List<DatasetColumnResponse> NAME_CNT =
      List.of(col("name", "TEXT", true), col("cnt", "INTEGER", true));

  /** 매핑이 없으면 헤더 이름을 글자 그대로 컬럼 이름과 견준다. */
  @Test
  void fillsAnyColumn_withoutMappings_comparesHeaderNamesExactly() {
    // 매핑이 null 이든 빈 목록이든 헤더 이름 자체를 컬럼 이름으로 본다
    for (List<ColumnMappingEntry> mappings :
        java.util.Arrays.asList(null, List.<ColumnMappingEntry>of())) {
      assertThat(service.fillsAnyColumn(List.of("x", "y"), NAME_CNT, mappings)).isFalse();
      assertThat(service.fillsAnyColumn(List.of("name", "zzz"), NAME_CNT, mappings)).isTrue();
      // 행 Map 의 키와 같게 글자 그대로 비교한다 — 대소문자를 무시하지 않는다
      assertThat(service.fillsAnyColumn(List.of("Name"), NAME_CNT, mappings)).isFalse();
    }
  }

  /** 이름이 맞는 열이라도 모두 「가져오지 않음」이면 들어갈 열이 없다. */
  @Test
  void fillsAnyColumn_allUnmapped_false() {
    assertThat(
            service.fillsAnyColumn(
                List.of("name", "cnt"),
                NAME_CNT,
                List.of(new ColumnMappingEntry("name", null), new ColumnMappingEntry("cnt", null))))
        .isFalse();
  }

  /** 매핑의 파일 열이 실제 파일에 없으면 값이 들어가지 않는다. */
  @Test
  void fillsAnyColumn_mappedFileColumnMissingFromFile_false() {
    assertThat(
            service.fillsAnyColumn(
                List.of("x", "y"), NAME_CNT, List.of(new ColumnMappingEntry("nope", "name"))))
        .isFalse();
  }

  /** 매핑의 대상 컬럼이 데이터셋에 없으면 값이 들어가지 않는다. */
  @Test
  void fillsAnyColumn_mappedDatasetColumnMissingFromDataset_false() {
    assertThat(
            service.fillsAnyColumn(
                List.of("x", "y"), NAME_CNT, List.of(new ColumnMappingEntry("x", "nocolumn"))))
        .isFalse();
  }

  /** 한 열이라도 이어지면 나머지를 가져오지 않아도 받는다. */
  @Test
  void fillsAnyColumn_oneColumnMapped_true() {
    assertThat(
            service.fillsAnyColumn(
                List.of("x", "y"),
                NAME_CNT,
                List.of(new ColumnMappingEntry("x", "name"), new ColumnMappingEntry("y", null))))
        .isTrue();
  }
}
