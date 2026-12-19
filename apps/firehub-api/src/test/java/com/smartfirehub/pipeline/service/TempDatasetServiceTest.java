package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import com.smartfirehub.dataset.storage.mysql.MysqlDataTableStore;
import com.smartfirehub.global.tenant.TenantContext;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class TempDatasetServiceTest {

  @Mock DatasetRepository datasetRepository;
  @Mock DatasetService datasetService;
  @Mock DatasetColumnRepository columnRepository;

  @InjectMocks TempDatasetService tempDatasetService;

  // ------------------------------------------------------------------ //
  // sanitizeForTableName
  // ------------------------------------------------------------------ //

  @Test
  void sanitizeForTableName_asciiLettersAndNumbers_preserved() {
    String result = TempDatasetService.sanitizeForTableName("mysqlstep");
    assertThat(result).startsWith("mysqlstep");
    assertThat(result).matches("[a-z0-9_]+");
  }

  @Test
  void sanitizeForTableName_koreanChars_replacedWithUnderscore() {
    String result = TempDatasetService.sanitizeForTableName("데이터 정제");
    // Korean and spaces become underscores; hash appended
    assertThat(result).matches("[a-z0-9_]+");
    assertThat(result).isNotBlank();
  }

  @Test
  void sanitizeForTableName_specialChars_replacedWithUnderscore() {
    String result = TempDatasetService.sanitizeForTableName("API-Call Step!");
    assertThat(result).matches("[a-z0-9_]+");
    assertThat(result).doesNotContain("-").doesNotContain(" ").doesNotContain("!");
  }

  @Test
  void sanitizeForTableName_multipleConsecutiveSpecialChars_deduplicated() {
    String result = TempDatasetService.sanitizeForTableName("step---name");
    assertThat(result).doesNotContain("__");
    // Should not start or end with underscore before hash
    assertThat(result).matches("[a-z0-9_]+");
  }

  @Test
  void sanitizeForTableName_emptyOrPureSpecial_fallsBackToStep() {
    String result = TempDatasetService.sanitizeForTableName("!!!");
    assertThat(result).startsWith("step");
  }

  @Test
  void sanitizeForTableName_longName_truncatedTo30Chars() {
    String longName = "a".repeat(50);
    String result = TempDatasetService.sanitizeForTableName(longName);
    // base part is max 30 chars + "_" + 4-char hash
    assertThat(result.length()).isLessThanOrEqualTo(35);
  }

  @Test
  void sanitizeForTableName_appendsHashSuffix() {
    String result1 = TempDatasetService.sanitizeForTableName("step");
    String result2 = TempDatasetService.sanitizeForTableName("STEP");
    // Different input → different hash even if base is the same
    assertThat(result1).isNotEqualTo(result2);
  }

  // ------------------------------------------------------------------ //
  // hasSchemaChanged
  // ------------------------------------------------------------------ //

  @Test
  void hasSchemaChanged_sameColumns_returnsFalse() {
    Long datasetId = 1L;
    List<DatasetColumnResponse> existing =
        List.of(col("id", "INTEGER", false), col("name", "TEXT", false));
    when(columnRepository.findByDatasetId(datasetId)).thenReturn(existing);

    List<ColumnInfo> newCols =
        List.of(new ColumnInfo("id", "INTEGER"), new ColumnInfo("name", "TEXT"));

    assertThat(tempDatasetService.hasSchemaChanged(datasetId, newCols)).isFalse();
  }

  @Test
  void hasSchemaChanged_differentColumnType_returnsTrue() {
    Long datasetId = 2L;
    List<DatasetColumnResponse> existing =
        List.of(col("id", "INTEGER", false), col("name", "TEXT", false));
    when(columnRepository.findByDatasetId(datasetId)).thenReturn(existing);

    List<ColumnInfo> newCols =
        List.of(new ColumnInfo("id", "INTEGER"), new ColumnInfo("name", "DECIMAL"));

    assertThat(tempDatasetService.hasSchemaChanged(datasetId, newCols)).isTrue();
  }

  @Test
  void hasSchemaChanged_additionalColumn_returnsTrue() {
    Long datasetId = 3L;
    List<DatasetColumnResponse> existing = List.of(col("id", "INTEGER", false));
    when(columnRepository.findByDatasetId(datasetId)).thenReturn(existing);

    List<ColumnInfo> newCols =
        List.of(new ColumnInfo("id", "INTEGER"), new ColumnInfo("extra", "TEXT"));

    assertThat(tempDatasetService.hasSchemaChanged(datasetId, newCols)).isTrue();
  }

  @Test
  void hasSchemaChanged_pkColumnExcludedFromComparison_returnsFalse() {
    Long datasetId = 4L;
    List<DatasetColumnResponse> existing =
        List.of(
            col("import_id", "INTEGER", false), // import_id excluded
            colPk("pk_col", "INTEGER"), // PK excluded
            col("name", "TEXT", false));
    when(columnRepository.findByDatasetId(datasetId)).thenReturn(existing);

    List<ColumnInfo> newCols = List.of(new ColumnInfo("name", "TEXT"));

    assertThat(tempDatasetService.hasSchemaChanged(datasetId, newCols)).isFalse();
  }

  // ------------------------------------------------------------------ //
  // validateColumnsForNewTemp (WD-95)
  // ------------------------------------------------------------------ //

  /**
   * 옛 TEMP 를 지우기 전 사전 검증 — 실제 생성과 같은 규칙(이름 길이 상한·예약어·타입)을 쓰는지 확인한다. 검증 메서드는 DB 를 쓰지 않으므로 실제 {@link
   * DataTableService} 를 의존성 없이 만들어 쓴다(목으로 두면 검증 자체가 사라져 공허해진다).
   */
  @Test
  void validateColumnsForNewTemp_63자는_통과하고_64자_예약어_미지원타입은_거부된다() {
    TempDatasetService service =
        new TempDatasetService(
            datasetRepository,
            datasetService,
            columnRepository,
            new DataTableService(com.smartfirehub.support.ReservedNameResolvers.postgres()),
            org.mockito.Mockito.mock(PipelineDataSchema.class));
    String col63 = "c_" + "x".repeat(61);
    String col64 = "c_" + "x".repeat(62);

    service.validateColumnsForNewTemp(List.of(new ColumnInfo(col63, "TEXT")));

    assertThatThrownBy(
            () -> service.validateColumnsForNewTemp(List.of(new ColumnInfo(col64, "TEXT"))))
        .isInstanceOf(InvalidTableNameException.class)
        .hasMessage("필드명은 최대 63자까지 쓸 수 있습니다(입력 64자)");
    assertThatThrownBy(
            () -> service.validateColumnsForNewTemp(List.of(new ColumnInfo("id", "TEXT"))))
        .isInstanceOf(InvalidTableNameException.class)
        .hasMessageContaining("시스템 예약어");
    assertThatThrownBy(
            () -> service.validateColumnsForNewTemp(List.of(new ColumnInfo("ok", "NOPE"))))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /**
   * MySQL 테넌트(WD-1516)도 공통 검증({@link DataTableService#validateNewColumns})이 길이 한도(63자)와 MySQL 저장소의
   * 예약 컬럼을 옛 TEMP 를 지우기 전에 막는다 — 별도 MySQL 갈래 없이 실제 {@link DataTableService} 와 MySQL 저장소 예약어 규칙으로
   * 확인한다.
   */
  @Test
  void validateColumnsForNewTemp_mysql_rejects64CharsAndReservedColumn() {
    DataStoreResolver resolver = org.mockito.Mockito.mock(DataStoreResolver.class);
    when(resolver.tableStore())
        .thenReturn(org.mockito.Mockito.mock(MysqlDataTableStore.class, CALLS_REAL_METHODS));
    PipelineDataSchema schema = org.mockito.Mockito.mock(PipelineDataSchema.class);
    TempDatasetService service =
        new TempDatasetService(
            datasetRepository,
            datasetService,
            columnRepository,
            new DataTableService(resolver),
            schema);
    String col63 = "c_" + "x".repeat(61);
    String col64 = "c_" + "x".repeat(62);

    service.validateColumnsForNewTemp(List.of(new ColumnInfo(col63, "TEXT")));

    assertThatThrownBy(
            () -> service.validateColumnsForNewTemp(List.of(new ColumnInfo(col64, "TEXT"))))
        .isInstanceOf(InvalidTableNameException.class)
        .hasMessage("필드명은 최대 63자까지 쓸 수 있습니다(입력 64자)");
    // 형식에 걸리는 예약어(_updated_at)도 「예약어」 문구를 받으려면 테넌트 컨텍스트가 있어야 한다(실제 실행은 항상 테넌트 안이다).
    TenantContext.runScoped(
        1L,
        () -> {
          for (String reserved : ReservedColumnNames.MYSQL) {
            assertThatThrownBy(
                    () ->
                        service.validateColumnsForNewTemp(
                            List.of(new ColumnInfo(reserved, "TEXT"))))
                .as("예약 컬럼 %s", reserved)
                .isInstanceOf(InvalidTableNameException.class)
                .hasMessageContaining("예약");
          }
        });
  }

  /** 자동 생성 데이터셋 이름 규칙 — 100자 이하면 「파이프라인 이름 > 단계 이름 (자동생성)」 그대로, step id 를 붙이지 않는다. */
  @Test
  void datasetName_short_staysUnchanged() {
    assertThat(TempDatasetService.datasetName(1L, "P", "S"))
        .isEqualTo("P > S (자동생성)")
        .doesNotContain("#");
  }

  /**
   * 정확히 100자 경계 — 파이프라인 50자 + " > "(3) + 스텝 40자 + " (자동생성)"(7) = 100코드포인트. 상한이 100자 이하라 경계값 100자까지는
   * 짧은 쪽(short)으로 끝나야 하고, step id 를 붙이지 않는다(`<=` 를 `<` 로 바꾸는 회귀는 이 TC 만 걸린다).
   */
  @Test
  void datasetName_exact100_staysUnchangedWithoutStepId() {
    String pipeline = "가".repeat(50);
    String step = "나".repeat(40);
    String expected = pipeline + " > " + step + " (자동생성)";
    assertThat(expected.codePointCount(0, expected.length())).isEqualTo(100);

    assertThat(TempDatasetService.datasetName(7L, pipeline, step))
        .isEqualTo(expected)
        .doesNotContain("#");
  }

  @Test
  void datasetName_overLimit_appendsStepIdAndStaysWithin100() {
    String pipeline = "가".repeat(100);
    String name = TempDatasetService.datasetName(7L, pipeline, "s1");
    assertThat(name.codePointCount(0, name.length())).isLessThanOrEqualTo(100);
    assertThat(name).contains("#7").endsWith("(자동생성)");
    // 파이프라인 100자 경로 — 남은 길이 85(=100−(" > s1 #7 (자동생성)" 15))에 맞춰 앞 84자+`…` 로 잘린다
    assertThat(name).startsWith("가".repeat(84) + "…");
  }

  /**
   * 파이프라인 50자 + 스텝 100자 — 스텝을 40자로 자른 뒤에도 넘으면(50+3+41+` #9`+` (자동생성)` = 104자) 파이프라인도 남은 길이(46자)에 맞춰
   * `…` 로 잘린다. 기획안 완료 기준의 「파이프라인 이름은 자르지 않는다」는 산술 오류라 Global Constraint 줄이는 순서 (2) 를 따른다 — 결과는 정확히
   * 100자.
   */
  @Test
  void datasetName_pipeline50AndStep100_truncatesBothToExactly100WithStepId() {
    String pipeline = "가".repeat(50);
    String step = "나".repeat(100);
    String name = TempDatasetService.datasetName(9L, pipeline, step);

    // 남은 길이 = 100 − (" > " 3 + 스텝 40자+`…` 41 + " #9" 3 + " (자동생성)" 7) = 46 → 파이프라인 50자 → 앞 45자+`…`
    String expected = "가".repeat(45) + "… > " + "나".repeat(40) + "… #9 (자동생성)";
    assertThat(name).isEqualTo(expected);
    assertThat(name.codePointCount(0, name.length())).isLessThanOrEqualTo(100);
    assertThat(name).startsWith("가".repeat(45) + "… > "); // 파이프라인도 `…` 로 잘렸다
    assertThat(name).contains("나".repeat(40) + "…"); // 스텝 앞 40자 + `…`
    assertThat(name).contains("#9");
    assertThat(name).endsWith("(자동생성)");
  }

  @Test
  void datasetName_samePipelineSamePrefixSteps_differ() {
    String pipeline = "가".repeat(100);
    String stepA = "a".repeat(40) + "X".repeat(60);
    String stepB = "a".repeat(40) + "Y".repeat(60);
    assertThat(TempDatasetService.datasetName(1L, pipeline, stepA))
        .isNotEqualTo(TempDatasetService.datasetName(2L, pipeline, stepB));
  }

  /**
   * 앞 60자(파이프라인 절단 예산 46자를 넉넉히 넘는다)가 같은 두 100자 파이프라인 이름 — 절단해 남는 앞부분이 완전히 같으므로 두 이름을 서로 다르게 만드는 것은
   * 오직 step id 하나뿐이다. step id 가 없으면 두 파이프라인의 자동 이름이 그대로 겹쳐 사용자 목록에서 결과를 구분할 수 없다(겹침 TC — 이름 중복
   * 검사·유일 인덱스는 러너 스레드에 걸리지 않아 실행 자체는 막히지 않는다).
   */
  @Test
  void datasetName_samePrefixPipelines_differ() {
    String pipelineA = "가".repeat(60) + "A".repeat(40);
    String pipelineB = "가".repeat(60) + "B".repeat(40);
    String step = "나".repeat(100);
    String nameA = TempDatasetService.datasetName(1L, pipelineA, step);
    String nameB = TempDatasetService.datasetName(2L, pipelineB, step);

    assertThat(nameA).isNotEqualTo(nameB);
    assertThat(nameA.codePointCount(0, nameA.length())).isLessThanOrEqualTo(100);
    assertThat(nameB.codePointCount(0, nameB.length())).isLessThanOrEqualTo(100);
    assertThat(nameA).endsWith("(자동생성)").contains("#1");
    assertThat(nameB).endsWith("(자동생성)").contains("#2");
    // 각자 자기 step id 를 달고, id 를 빼면 나머지는 같다 — 차이가 step id 에서만 나옴을 증명한다
    assertThat(nameA.replace(" #1", "")).isEqualTo(nameB.replace(" #2", ""));
  }

  /**
   * 이모지(서로게이트 쌍)가 40자·100자 절단 경계에 걸치는 스텝 — 스텝 앞에 홀수 길이의 ASCII+한글 접두사(`s_단`, 3자)를 두어, char 단위
   * `substring(0, 40)` 으로 자르면 40 번째 char(인덱스 39)가 이모지 쌍의 높은 서로게이트에 정확히 걸린다. 코드 포인트 단위 절단만이 (1) 절반짜리
   * 서로게이트가 하나도 없는 결과와 (2) 이모지 37개가 통째로 남는 절단 자리를 만든다 — char 단위 구현으로는 두 단언 모두 실패해야 한다.
   */
  @Test
  void datasetName_emojiAtTruncationBoundary_noBrokenSurrogate() {
    String pipeline = "가".repeat(100);
    // 3자 접두사 + 이모지 97개 = 100코드포인트(100자 경계). char 39 = 이모지 #19 의 높은 서로게이트 → char 단위 40자 컷이 쌍을 가른다
    String step = "s_단" + "🙂".repeat(97);
    assertThat(step.codePointCount(0, step.length())).isEqualTo(100);
    String name = TempDatasetService.datasetName(1L, pipeline, step);

    // (a) 결과 전체를 코드 포인트 단위로 훑어 절반짜리 서로게이트(U+D800–U+DFFF)를 찾는다 — 짝지어진 쌍은 한 번에 통과한다
    for (int i = 0; i < name.length(); ) {
      int cp = name.codePointAt(i);
      assertThat(cp >= 0xD800 && cp <= 0xDFFF).as("절반짜리 서로게이트 U+%04X", cp).isFalse();
      i += Character.charCount(cp);
    }
    // (b) 이름 상한 100자
    assertThat(name.codePointCount(0, name.length())).isLessThanOrEqualTo(100);
    // (c) 절단 자리가 이모지를 통째로 남긴다 — 스텝 앞 40코드포인트 = "s_단" + 이모지 37개, 그 뒤에 `…`
    assertThat(name).contains("s_단" + "🙂".repeat(37) + "…");
    assertThat(name.codePoints().filter(cp -> cp == 0x1F642).count())
        .as("결과에 통째로 남은 이모지 수")
        .isEqualTo(37);
  }

  // ------------------------------------------------------------------ //
  // Helpers
  // ------------------------------------------------------------------ //

  private DatasetColumnResponse col(String name, String dataType, boolean isPk) {
    return new DatasetColumnResponse(null, name, null, dataType, null, true, false, null, 0, isPk);
  }

  private DatasetColumnResponse colPk(String name, String dataType) {
    return new DatasetColumnResponse(null, name, null, dataType, null, false, false, null, 0, true);
  }
}
