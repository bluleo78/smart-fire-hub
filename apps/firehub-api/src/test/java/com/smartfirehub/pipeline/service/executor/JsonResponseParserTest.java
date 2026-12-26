package com.smartfirehub.pipeline.service.executor;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * JsonResponseParser 의 데이터 경로 정규화 시험(WD-940).
 *
 * <p>끈(코드 없이 구성한) API 호출은 데이터 경로를 비워 둘 수 있다. 빈 경로는 루트 「$」로 읽어야 하며, 예전에는 JsonPath 가 빈 경로를 거부해 실행이
 * 실패했다.
 */
class JsonResponseParserTest {

  private final JsonResponseParser parser = new JsonResponseParser();

  /** 정수 필드 하나만 매핑하는 설정 — 모든 시험이 같은 매핑을 쓴다. */
  private final List<ApiCallConfig.FieldMapping> mappings =
      List.of(new ApiCallConfig.FieldMapping("a", "a", "INTEGER", null, null, null));

  private final Map<String, String> columnTypeMap = Map.of("a", "INTEGER");

  /** 빈 데이터 경로(null, 빈 문자열, 공백)는 루트 배열의 각 항목을 한 행으로 읽는다. */
  @ParameterizedTest
  @NullSource
  @ValueSource(strings = {"", "   "})
  void 빈_데이터_경로는_루트_배열을_행으로_읽는다(String dataPath) {
    String json = "[{\"a\":1},{\"a\":2}]";

    List<Map<String, Object>> rows = parser.parseAndMap(json, dataPath, mappings, columnTypeMap, 0);

    // 같은 입력을 명시적 루트 「$」로 읽은 결과와 똑같아야 한다.
    List<Map<String, Object>> expected = parser.parseAndMap(json, "$", mappings, columnTypeMap, 0);
    assertThat(rows).hasSize(2);
    assertThat(rows.get(0)).containsEntry("a", 1L);
    assertThat(rows.get(1)).containsEntry("a", 2L);
    assertThat(rows).isEqualTo(expected);
  }

  /** 빈 데이터 경로에서 루트가 객체면 그 객체 하나가 한 행이 된다. */
  @Test
  void 빈_데이터_경로와_루트_객체는_한_행() {
    String json = "{\"a\":3}";

    List<Map<String, Object>> rows = parser.parseAndMap(json, "", mappings, columnTypeMap, 0);

    List<Map<String, Object>> expected = parser.parseAndMap(json, "$", mappings, columnTypeMap, 0);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0)).containsEntry("a", 3L);
    assertThat(rows).isEqualTo(expected);
  }

  /** 빈 데이터 경로에서 루트가 빈 배열이면 0행이다(실패가 아니다). */
  @Test
  void 빈_데이터_경로와_빈_배열은_0행() {
    List<Map<String, Object>> rows = parser.parseAndMap("[]", "", mappings, columnTypeMap, 0);

    assertThat(rows).isEmpty();
  }

  /** WD-1002: 문법이 틀린 JSON 경로는 InvalidPathException 이 아니라 ApiCallException 으로 감싼다. */
  @Test
  void readPath_invalidSyntax_throwsApiCallException() {
    assertThatThrownBy(() -> parser.readPath("{\"total\":3}", "$.[", Object.class))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("JSON 경로 형식이 올바르지 않습니다: $.[");
  }

  /** WD-1002: 평가 중 오류(숫자에 집계 함수)도 ApiCallException 으로 감싸 호출처가 부분 페이지 멈춤으로 넘어가게 한다. */
  @Test
  void readPath_evaluationError_throwsApiCallException() {
    assertThatThrownBy(() -> parser.readPath("{\"total\":3}", "$.total.max()", Object.class))
        .isInstanceOf(ApiCallException.class)
        .hasMessage("JSON 경로를 읽을 수 없습니다: $.total.max()");
  }

  /** WD-1045: 항목이 있는데 매핑이 null 이면 NPE 가 아니라 안내 문구의 ApiCallException 으로 실패한다. */
  @Test
  void parseAndMap_nullMappingsWithItems_failsWithGuidance() {
    assertThatThrownBy(() -> parser.parseAndMap("{\"d\":[{\"a\":1}]}", "$.d", null, null, 0))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.noFieldMappings());
  }

  /** WD-1045: 매핑이 빈 목록이어도 같은 안내 문구로 실패한다. */
  @Test
  void parseAndMap_emptyMappingsWithItems_failsWithGuidance() {
    assertThatThrownBy(() -> parser.parseAndMap("{\"d\":[{\"a\":1}]}", "$.d", List.of(), null, 0))
        .isInstanceOf(ApiCallException.class)
        .hasMessage(ApiCallErrorMessages.noFieldMappings());
  }

  /** WD-1045: 응답 항목이 없으면 매핑이 null 이어도 실패 없이 0행이다. */
  @Test
  void parseAndMap_nullMappingsEmptyItems_returnsNoRows() {
    assertThat(parser.parseAndMap("{\"d\":[]}", "$.d", null, null, 0)).isEmpty();
  }

  /** WD-2003: 날짜·시각 필드 하나(d)만 매핑해 파싱한다. */
  private Object parseTemporal(String value, String type, String format, String zone) {
    List<ApiCallConfig.FieldMapping> temporal =
        List.of(new ApiCallConfig.FieldMapping("d", "d", type, format, null, zone));
    return parser
        .parseAndMap("[{\"d\":\"" + value + "\"}]", "$", temporal, Map.of("d", type), 0)
        .get(0)
        .get("d");
  }

  /** WD-2003: 적은 연도나 KST 로 바꾼 뒤의 연도가 1~9999 밖이면 값 변환 실패다. */
  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      quoteCharacter = '"',
      nullValues = "-",
      value = {
        "0000-01-01 | DATE | - | -",
        "-0001-01-01 | DATE | - | -",
        "+12345-01-01 | DATE | - | -",
        "0000-01-01 | DATE | uuuu-MM-dd | -",
        "0000-01-01T00:00:00 | TIMESTAMP | - | -",
        "0000-12-31T23:00:00-05:00 | TIMESTAMP | - | -",
        "0001-01-01T00:00:00+09:00 | TIMESTAMP | - | -",
        "9999-12-31T23:00:00-05:00 | TIMESTAMP | - | -",
        "0001-01-01T00:00:00+09:00 | TIMESTAMP | uuuu-MM-dd'T'HH:mm:ssXXX | -",
        "9999-12-31T23:59:59Z | TIMESTAMP | - | -",
        "9999-12-31T15:00:00 | TIMESTAMP | - | UTC",
      })
  void 저장할_수_없는_연도는_변환_실패(String value, String type, String format, String zone) {
    assertThatThrownBy(() -> parseTemporal(value, type, format, zone))
        .isInstanceOf(ApiCallException.class)
        .hasMessageContaining(value)
        .hasMessageContaining("(" + type + ")")
        .hasMessageContaining("변환할 수 없습니다");
  }

  /** WD-2003: 0001·9999 경계 값은 그대로 받는다. */
  @Test
  void 경계_연도는_그대로_받는다() {
    assertThat(parseTemporal("0001-01-01", "DATE", null, null)).isEqualTo(LocalDate.of(1, 1, 1));
    assertThat(parseTemporal("9999-12-31", "DATE", null, null))
        .isEqualTo(LocalDate.of(9999, 12, 31));
    assertThat(parseTemporal("9999-12-31T23:59:59", "TIMESTAMP", null, null))
        .isEqualTo(LocalDateTime.of(9999, 12, 31, 23, 59, 59));
    assertThat(parseTemporal("9999-12-31T23:59:59+09:00", "TIMESTAMP", null, null))
        .isEqualTo(LocalDateTime.of(9999, 12, 31, 23, 59, 59));
  }

  /**
   * WD-2066: 시간대가 붙은 시각(또는 sourceTimezone 이 있는 시각)은 Asia/Seoul 벽시계로 저장하고, 둘 다 없으면 적힌 그대로다. 1908년 전
   * 서울 지방 평균시(+08:27:52)와 1988년 서머타임(+10:00)도 IANA 규칙을 따른다.
   */
  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      nullValues = "-",
      value = {
        "2026-12-26T09:00:00+09:00 | - | 2026-12-26T09:00:00",
        "2026-12-26T00:00:00Z | - | 2026-12-26T09:00:00",
        "2026-12-26T09:00:00 | - | 2026-12-26T09:00:00",
        "2026-12-25T15:30:00Z | - | 2026-12-26T00:30:00",
        "2026-12-26T00:00:00 | UTC | 2026-12-26T09:00:00",
        "2026-12-26T09:00:00 | Asia/Seoul | 2026-12-26T09:00:00",
        "0001-01-01T00:00:00Z | - | 0001-01-01T08:27:52",
        "0001-01-01T00:00:00+08:00 | - | 0001-01-01T00:27:52",
        "0001-01-01T00:00:00 | Asia/Seoul | 0001-01-01T00:00:00",
        "1988-07-01T00:00:00Z | - | 1988-07-01T10:00:00",
      })
  void 시간대가_붙은_시각은_한국_시간_벽시계로_저장한다(String value, String zone, String expected) {
    assertThat(parseTemporal(value, "TIMESTAMP", null, zone))
        .isEqualTo(LocalDateTime.parse(expected));
  }

  /**
   * WD-2066: 날짜 형식을 정한 매핑도 값에 붙은 시간대를 읽어 한국 시간으로 바꾼다. 형식 끝의 글자 {@code 'Z'} 는 UTC 표기로 보되, 원본 시간대를
   * 정했으면 그 설정을 따른다.
   */
  @ParameterizedTest
  @CsvSource(
      delimiter = '|',
      quoteCharacter = '"',
      nullValues = "-",
      value = {
        "2026-12-26T00:00:00Z | yyyy-MM-dd'T'HH:mm:ss'Z' | - | 2026-12-26T09:00:00",
        "2026-12-26T00:00:00Z | yyyy-MM-dd'T'HH:mm:ss'Z' | Asia/Seoul | 2026-12-26T00:00:00",
        "2026-12-26T00:00:00.000Z | yyyy-MM-dd'T'HH:mm:ss'.000Z' | - | 2026-12-26T09:00:00",
        "2026-12-26T00:00:00.000Z | yyyy-MM-dd'T'HH:mm:ss'.000Z' | Asia/Seoul | 2026-12-26T00:00:00",
        "2026-12-26 00:00:00 GMT | yyyy-MM-dd HH:mm:ss 'GMT' | - | 2026-12-26T09:00:00",
        "2026-12-26 00:00:00 GMT | yyyy-MM-dd HH:mm:ss' GMT' | - | 2026-12-26T09:00:00",
        "2026-12-26T00:00:00+00:00 | yyyy-MM-dd'T'HH:mm:ss+00:00 | - | 2026-12-26T09:00:00",
        "2026-12-26T00:00:00Z | yyyy-MM-dd'T'HH:mm:ssX | - | 2026-12-26T09:00:00",
        "2026-12-26 00:00:00 GMT | yyyy-MM-dd HH:mm:ss zzz | - | 2026-12-26T09:00:00",
        "26/12/2026 09:00 | dd/MM/yyyy HH:mm | - | 2026-12-26T09:00:00",
      })
  void 날짜_형식을_정한_시각도_붙은_시간대를_읽는다(String value, String format, String zone, String expected) {
    assertThat(parseTemporal(value, "TIMESTAMP", format, zone))
        .isEqualTo(LocalDateTime.parse(expected));
  }

  /** WD-2066: JVM 기본 시간대가 달라도 저장값은 같다. */
  @Test
  void 저장값은_JVM_기본_시간대와_무관하다() {
    TimeZone original = TimeZone.getDefault();
    try {
      TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"));
      assertThat(parseTemporal("2026-12-26T00:00:00Z", "TIMESTAMP", null, null))
          .isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
      assertThat(parseTemporal("2026-12-26T09:00:00", "TIMESTAMP", null, null))
          .isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
    } finally {
      TimeZone.setDefault(original);
    }
  }

  /** WD-2003: 마이크로초 아래는 버린다 — DB 가 반올림하면 확인을 통과한 9999년 끝 값이 10000년으로 저장된다. */
  @Test
  void 마이크로초_아래는_반올림하지_않고_버린다() {
    LocalDateTime lastMicro = LocalDateTime.of(9999, 12, 31, 23, 59, 59, 999_999_000);
    assertThat(parseTemporal("9999-12-31T23:59:59.9999999", "TIMESTAMP", null, null))
        .isEqualTo(lastMicro);
    assertThat(parseTemporal("9999-12-31T23:59:59.9999999+09:00", "TIMESTAMP", null, null))
        .isEqualTo(lastMicro);
  }
}
