package com.smartfirehub.pipeline.service.executor;

import com.jayway.jsonpath.InvalidJsonException;
import com.jayway.jsonpath.InvalidPathException;
import com.jayway.jsonpath.JsonPath;
import com.jayway.jsonpath.JsonPathException;
import com.jayway.jsonpath.PathNotFoundException;
import com.smartfirehub.global.util.StorageTimeZone;
import com.smartfirehub.pipeline.service.ValueConversion;
import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

@Slf4j
@Service
public class JsonResponseParser {

  /**
   * Parses a JSON response string, extracts an array at the given JSONPath, and maps each element
   * to a row according to the provided field mappings.
   *
   * <p>값을 컬럼 타입으로 바꿀 수 없으면 행·필드·값·타입을 짚는 {@link ApiCallException} 으로 실패한다(WD-431, 규칙은 {@link
   * ValueConversion}). DB 에 쓰기 전에 페이지 전체를 변환하므로 실패한 페이지는 한 행도 적재되지 않는다.
   *
   * @param jsonResponse raw JSON string
   * @param dataPath JSONPath expression to the data array (e.g. "$.data.items")
   * @param fieldMappings column mapping rules
   * @param rowOffset 앞 페이지까지 받은 응답 항목 수 — 실패 문구의 행 번호가 페이지를 넘어 이어지게 한다(단건 호출은 0)
   * @return list of mapped rows ready for insertBatch
   * @throws ApiCallException if the dataPath is not found, 매핑 설정이 잘못됐거나 값을 변환할 수 없을 때
   */
  public List<Map<String, Object>> parseAndMap(
      String jsonResponse,
      String dataPath,
      List<ApiCallConfig.FieldMapping> fieldMappings,
      Map<String, String> columnTypeMap,
      int rowOffset) {

    List<?> rawList = extractItems(jsonResponse, dataPath);

    // 항목이 있는데 매핑이 없으면 NPE·빈 행 대신 안내 문구로 실패한다(WD-1045). 항목이 없으면 예전처럼 0행으로 둔다.
    if (!rawList.isEmpty() && (fieldMappings == null || fieldMappings.isEmpty())) {
      throw new ApiCallException(ApiCallErrorMessages.noFieldMappings());
    }

    // 매핑별 타입·날짜 형식·시간대는 행마다가 아니라 한 번만 풀어 둔다 — 잘못된 설정은 여기서 설정 오류로 알린다(WD-431).
    // 항목이 없으면 값 변환이 없으므로 예전처럼 설정을 검사하지 않는다.
    List<ResolvedMapping> resolved =
        rawList.isEmpty() ? List.of() : resolve(fieldMappings, columnTypeMap);
    List<Map<String, Object>> result = new ArrayList<>(rawList.size());
    for (int i = 0; i < rawList.size(); i++) {
      // 행 번호는 응답 항목 순번(1부터, 앞 페이지 다음부터)이다(WD-431).
      result.add(mapItem(rawList.get(i), resolved, rowOffset + i + 1));
    }
    return result;
  }

  /**
   * 응답에서 dataPath 위치의 항목 목록을 꺼낸다. JSON 여부 검사·경로 오류 변환·단일 객체 감싸기·null 의 빈 목록 처리를 한곳에 둬 {@link
   * #parseAndMap} 과 {@link #parseRawItems} 가 같은 규칙을 쓰게 한다.
   */
  private List<?> extractItems(String jsonResponse, String dataPath) {
    // JSON 이 아닌 응답(HTML 오류 페이지·평문·빈 본문)을 먼저 걸러 낸다(WD-150). jayway 의 기본 파서(json-smart)는 관대해서
    // HTML 을 문자열 하나로 읽어 버리고, 그러면 「데이터 경로를 찾을 수 없습니다」나 0행 성공처럼 원인과 다른 결과가 나온다.
    // Python 실행기는 resp.json() 실패로 같은 상황을 「JSON 형식이 아닙니다」로 알린다 — 같은 문구를 쓴다.
    if (!looksLikeJson(jsonResponse)) {
      throw new ApiCallException(ApiCallErrorMessages.notJson());
    }

    // 데이터 경로가 비어 있으면(null·빈 문자열·공백) 루트 「$」로 읽는다(WD-940). API 가져오기 마법사는 경로를 비우면
    // 빈 문자열로 저장하는데 JsonPath 는 빈 경로를 거부해 실행이 실패하기 때문이다. 미리보기(ApiCallPreviewService)와
    // Python 실행기의 _extract_data 도 같은 규칙이다.
    String path = (dataPath == null || dataPath.isBlank()) ? "$" : dataPath;

    Object extracted;
    try {
      extracted = JsonPath.read(jsonResponse, path);
    } catch (PathNotFoundException e) {
      // 실행 상세·「테스트 호출」에 그대로 보이는 문구라 한국어로 둔다(WD-150). Python 실행기도 같은 규칙·같은 문구로 실패한다(WD-212) —
      // 정의된 경로(필드·인덱스만)가 없거나, 와일드카드·필터 앞까지의 경로가 없을 때다. 와일드카드 뒤가 비면 예외 없이 빈 목록(0행)이다.
      throw new ApiCallException(ApiCallErrorMessages.dataPathNotFound(path), e);
    } catch (InvalidJsonException e) {
      // HTML 오류 페이지 등 JSON 이 아닌 응답 — jayway 의 영어 원문 대신 공용 안내를 쓴다(WD-150, Python 실행기와 같은 문구).
      throw new ApiCallException(ApiCallErrorMessages.notJson(), e);
    } catch (InvalidPathException e) {
      // JSONPath 문법 오류(WD-212). PathNotFoundException 이 이 클래스의 하위라 위 catch 뒤에 둔다
      // (순서를 바꾸면 「찾을 수 없음」이 문법 오류로 보인다). 예전에는 jayway 영어 원문이 스텝 오류로 그대로 저장됐다.
      // Python 실행기와 같은 문구다.
      throw new ApiCallException(ApiCallErrorMessages.dataPathInvalid(path), e);
    }

    List<?> rawList;
    if (extracted == null) {
      // 경로 값이 JSON null 이면 0행으로 본다(WD-212) — 빈 배열과 같은 「데이터 없음」이다. 예전에는 List.of(null) 이 NPE 를 던져
      // 메시지 없는 실패가 저장됐다. Python 실행기도 null 을 0행으로 처리한다.
      rawList = List.of();
    } else if (extracted instanceof List<?> list) {
      rawList = list;
    } else {
      rawList = List.of(extracted);
    }
    return rawList;
  }

  /**
   * 원본 모드 항목 — 객체 항목만 담은 목록과 전체 항목 수(WD-947 리뷰). 객체가 아닌 항목은 실행기(parseAndMap)가 빈 맵으로 읽어 매핑해도 NULL 만
   * 적재되므로 행으로 만들지 않고 {@code total} 에만 센다.
   */
  public record RawItems(List<Map<String, Object>> objects, int total) {}

  /**
   * 매핑 없이 응답 항목을 원본 그대로 읽는다(WD-947 미리보기용). 객체 항목은 최상위 키→원래 값(중첩 객체·배열은 Map/List 그대로, 스칼라·null 도
   * 그대로) 행이 된다. 객체가 아닌 항목(숫자·문자열 등)은 행으로 만들지 않는다 — 적재할 수 없는 {@code value} 열을 자동 채움이 고르지 않게 하려는
   * 것(WD-947 리뷰)이며 전체 항목 수({@link RawItems#total})에만 센다. 항목마다 키가 달라도 그대로 두며 없는 키는 행에 넣지 않는다.
   * 가림·자르기·직렬화는 호출자가 한다.
   *
   * @throws ApiCallException JSON 이 아니거나 dataPath 가 없거나 문법이 잘못됐을 때(parseAndMap 과 같음)
   */
  public RawItems parseRawItems(String json, String dataPath) {
    List<?> items = extractItems(json, dataPath);
    List<Map<String, Object>> rows = new ArrayList<>(items.size());
    for (Object item : items) {
      if (item instanceof Map<?, ?> m) {
        Map<String, Object> row = new LinkedHashMap<>();
        for (Map.Entry<?, ?> e : m.entrySet()) {
          row.put(String.valueOf(e.getKey()), e.getValue());
        }
        rows.add(row);
      }
    }
    return new RawItems(rows, items.size());
  }

  /**
   * dataPath 위치의 원본 항목을 {@link #parseAndMap} 과 같은 순서·개수로 돌려준다(WD-1008 미리보기용) — 매핑 결과 행 i 가 항목 i 에서
   * 왔음을 알아, 객체·배열이던 칸이 문자열로 바뀐 경우를 찾는 데 쓴다. 객체가 아닌 항목도 그대로 포함한다.
   */
  public List<?> parseItems(String json, String dataPath) {
    return extractItems(json, dataPath);
  }

  /** 매핑 설정(타입·날짜 형식·시간대)만 검사한다 — parseAndMap 과 같은 풀기 단계를 쓰며, 잘못되면 설정 오류(ApiCallException)를 던진다. */
  public void validateMappings(List<ApiCallConfig.FieldMapping> mappings) {
    resolve(mappings, null);
  }

  /**
   * 필드 매핑 하나를 행 루프 전에 푼 결과 — 대문자 타입(없으면 null), 날짜 형식(없으면 null), 원본 시간대(TIMESTAMP 에 지정했을 때만, 없으면
   * null).
   */
  private record ResolvedMapping(
      ApiCallConfig.FieldMapping mapping,
      String upperType,
      DateTimeFormatter formatter,
      ZoneId zone) {}

  /** 데이터셋 컬럼 타입을 우선하고(없으면 매핑의 dataType), DATE·TIMESTAMP 의 형식·시간대를 검증해 둔다. */
  private static List<ResolvedMapping> resolve(
      List<ApiCallConfig.FieldMapping> fieldMappings, Map<String, String> columnTypeMap) {
    List<ResolvedMapping> out = new ArrayList<>(fieldMappings.size());
    for (ApiCallConfig.FieldMapping mapping : fieldMappings) {
      String type =
          columnTypeMap != null
              ? columnTypeMap.getOrDefault(mapping.targetColumn(), mapping.dataType())
              : mapping.dataType();
      String upper = type == null ? null : type.toUpperCase(Locale.ROOT);
      boolean temporal = "DATE".equals(upper) || "TIMESTAMP".equals(upper);
      DateTimeFormatter formatter = temporal ? formatter(mapping) : null;
      ZoneId zone = "TIMESTAMP".equals(upper) ? sourceZone(mapping) : null;
      out.add(new ResolvedMapping(mapping, upper, formatter, zone));
    }
    return out;
  }

  @SuppressWarnings("unchecked")
  private Map<String, Object> mapItem(Object item, List<ResolvedMapping> resolved, int rowNumber) {
    Map<String, Object> sourceMap =
        item instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
    Map<String, Object> row = new LinkedHashMap<>();

    for (ResolvedMapping rm : resolved) {
      ApiCallConfig.FieldMapping mapping = rm.mapping();
      Object rawValue = sourceMap.get(mapping.sourceField());
      try {
        row.put(mapping.targetColumn(), convertValue(rawValue, rm));
      } catch (ValueConversion.Failed e) {
        // 원문(영어) 예외는 로그에만 남기고, 사용자에게는 행·필드·값·타입을 짚는 한국어 문구를 보인다.
        log.debug("API 응답 값 변환 실패: row={} field={}", rowNumber, mapping.sourceField(), e);
        throw new ApiCallException(
            ApiCallErrorMessages.valueConversion(
                rowNumber,
                mapping.sourceField(),
                mapping.targetColumn(),
                ValueConversion.pyStr(rawValue),
                rm.upperType()),
            e);
      }
    }

    return row;
  }

  /** 값 하나를 컬럼 타입으로 바꾼다. 파서 예외는 {@link ValueConversion.Failed} 로 바꿔 던진다(호출부는 그것만 잡는다). */
  private Object convertValue(Object rawValue, ResolvedMapping rm) {
    String upper = rm.upperType();
    if (rawValue == null || upper == null) {
      // 타입 정보가 없으면 Jackson 의 원래 타입(Integer·Long·Double·Boolean·String)을 그대로 둬 JDBC 가 바인딩하게 한다.
      return rawValue;
    }
    if (ValueConversion.isBlankNull(rawValue, upper)) {
      return null;
    }
    ApiCallConfig.FieldMapping mapping = rm.mapping();
    try {
      return switch (upper) {
        case "TEXT", "VARCHAR" -> rawValue.toString();
        case "INTEGER" -> toLong(rawValue, mapping);
        case "DECIMAL" -> toBigDecimal(rawValue, mapping);
        case "BOOLEAN" -> ValueConversion.toBooleanStrict(rawValue);
        case "DATE" -> toLocalDate(rawValue, rm);
        case "TIMESTAMP" -> toLocalDateTime(rawValue, rm);
        case "GEOMETRY" -> rawValue instanceof String ? rawValue : rawValue.toString();
        default -> rawValue;
      };
    } catch (NumberFormatException | ArithmeticException | DateTimeException e) {
      // NumberFormatException(BigDecimal), DateTimeParseException(날짜) 등 — 값 변환 실패로 통일한다.
      throw new ValueConversion.Failed(e);
    }
  }

  /**
   * 64비트 정수로 바꾼다 — 규칙은 {@link ValueConversion#toLongStrict}(WD-431). comma_separated 면 쉼표를 먼저 뺀다.
   */
  private Long toLong(Object value, ApiCallConfig.FieldMapping mapping) {
    if (value instanceof String s && "comma_separated".equalsIgnoreCase(mapping.numberFormat())) {
      value = s.replace(",", "");
    }
    return ValueConversion.toLongStrict(value);
  }

  private BigDecimal toBigDecimal(Object value, ApiCallConfig.FieldMapping mapping) {
    if (value instanceof Number n) {
      return new BigDecimal(n.toString());
    }
    String s = value.toString();
    if ("comma_separated".equalsIgnoreCase(mapping.numberFormat())) {
      s = s.replace(",", "");
    }
    return new BigDecimal(s.strip());
  }

  /** 필드 매핑의 날짜 형식(없으면 null). 패턴 자체가 잘못됐으면 값 변환 실패가 아니라 설정 오류로 알린다(WD-431). */
  private static DateTimeFormatter formatter(ApiCallConfig.FieldMapping mapping) {
    String fmt = mapping.dateFormat();
    if (fmt == null || fmt.isBlank()) {
      return null;
    }
    try {
      return DateTimeFormatter.ofPattern(fmt);
    } catch (IllegalArgumentException e) {
      throw new ApiCallException(
          ApiCallErrorMessages.invalidDateFormat(mapping.sourceField(), fmt), e);
    }
  }

  /**
   * 날짜 형식 끝에 글자로 적은 UTC 표기 — {@code 'Z'}·{@code 'GMT'}·{@code 'UTC'}·{@code +00:00}(+·숫자·콜론은 따옴표
   * 없이도 글자다). {@code '.000Z'} 처럼 같은 따옴표 안에 다른 글자가 앞에 있어도 된다. 실행기의 {@code _TRAILING_UTC_LITERAL} 과
   * 같은 표기를 받는다.
   */
  private static final Pattern TRAILING_UTC_LITERAL =
      Pattern.compile("(?:'[^']*(?:Z|GMT|UTC)'|'?\\+00:?00'?)\\s*$");

  /**
   * 필드 매핑의 원본 시간대(없으면 null — 시간대 없는 값을 적힌 그대로 저장한다, WD-2066). 잘못된 시간대는 설정 오류로 알린다(WD-431).
   *
   * <p>날짜 형식이 글자로 적은 UTC 표기({@link #TRAILING_UTC_LITERAL})로 끝나면 파서는 시간대를 읽지 못하지만 값에는 UTC 표기가 붙어 있다.
   * 원본 시간대를 따로 정하지 않았으면 UTC 로 읽어, 형식 없이 받은 {@code …Z} 와 같은 값이 되게 한다.
   */
  private static ZoneId sourceZone(ApiCallConfig.FieldMapping mapping) {
    String tzStr = mapping.sourceTimezone();
    if (tzStr == null || tzStr.isBlank()) {
      String fmt = mapping.dateFormat();
      return fmt != null && TRAILING_UTC_LITERAL.matcher(fmt).find() ? ZoneOffset.UTC : null;
    }
    try {
      return ZoneId.of(tzStr);
    } catch (DateTimeException e) {
      throw new ApiCallException(
          ApiCallErrorMessages.invalidTimezone(mapping.sourceField(), tzStr), e);
    }
  }

  private LocalDate toLocalDate(Object value, ResolvedMapping rm) {
    String s = value.toString();
    LocalDate date =
        rm.formatter() != null ? LocalDate.parse(s, rm.formatter()) : LocalDate.parse(s);
    return ValueConversion.requireStorableYear(date);
  }

  /**
   * TIMESTAMP 값을 저장값(시간대 없는 Asia/Seoul 벽시계, WD-2066)으로 바꾼다. 시간대가 붙었거나 매핑에 원본 시간대가 있으면 KST 로 환산하고, 둘
   * 다 없으면 적힌 그대로다.
   */
  private LocalDateTime toLocalDateTime(Object value, ResolvedMapping rm) {
    String s = value.toString();
    DateTimeFormatter formatter = rm.formatter();
    ZonedDateTime zoned = null;

    // 시간대가 든 값(ZonedDateTime)으로 먼저 읽고, 아니면 LocalDateTime 으로 읽는다.
    // 연도 확인은 이 try 밖에서 한다 — 안에서 던지면 삼켜져 시간대를 무시한 파싱으로 떨어진다(WD-2003).
    try {
      zoned = formatter != null ? ZonedDateTime.parse(s, formatter) : ZonedDateTime.parse(s);
    } catch (Exception ignored) {
      // Fall through to LocalDateTime parse
    }
    if (zoned == null) {
      LocalDateTime written =
          formatter != null ? LocalDateTime.parse(s, formatter) : LocalDateTime.parse(s);
      if (rm.zone() == null) {
        return toStorable(written);
      }
      zoned = ZonedDateTime.of(written, rm.zone());
    }
    // 적은 값의 연도와 KST 로 바꾼 뒤(저장값)의 연도를 각각 확인한다(WD-2003).
    ValueConversion.requireStorableYear(zoned);
    return toStorable(StorageTimeZone.toStored(zoned));
  }

  /** 저장값의 연도를 확인하고 마이크로초 아래를 버린다. */
  private static LocalDateTime toStorable(LocalDateTime value) {
    // DB 는 마이크로초까지만 담고 그 아래는 반올림한다 — 9999-12-31T23:59:59.9999999 가 확인을 통과한 뒤 10000년으로 저장되지 않게
    // 여기서 버린다. Python 출력 적재와 실행기도 6자리로 자른다(WD-2003).
    return ValueConversion.requireStorableYear(value).truncatedTo(ChronoUnit.MICROS);
  }

  /**
   * JSON 값의 첫 글자로 시작하는지 본다 — 객체·배열·문자열·숫자·true/false/null. 엄격한 검증이 아니라 HTML({@code <})·평문 같은 흔한
   * 비JSON 응답을 가려내는 용도다(전체를 한 번 더 파싱하지 않으려고).
   */
  static boolean looksLikeJson(String body) {
    if (body == null) return false;
    for (int i = 0; i < body.length(); i++) {
      char c = body.charAt(i);
      if (Character.isWhitespace(c) || c == '\uFEFF') continue;
      return c == '{'
          || c == '['
          || c == '"'
          || c == '-'
          || (c >= '0' && c <= '9')
          || c == 't'
          || c == 'f'
          || c == 'n';
    }
    return false;
  }

  /**
   * Reads a single value from JSON at the given path.
   *
   * <p>WD-1002: 경로를 못 찾은 경우뿐 아니라 경로 문법 오류(InvalidPathException)·평가 오류(JsonPathException)도
   * ApiCallException 으로 감싼다. 호출처(totalPath)가 Python 실행기의 _read_path_safe 와 똑같이 두 경우 모두 "부분/빈 페이지
   * 멈춤"으로 되돌아가게 하기 위해서다. totalPath 는 전체 건수 힌트라 못 읽으면 빈 페이지나 페이지 크기보다 적은 페이지에서 멈춘다 — 서버가 페이지 크기보다 적게
   * 주는 API 면 일부만 받을 수 있어, 호출처가 실행 로그에 [WARN] 을 남긴다.
   *
   * @throws ApiCallException 경로가 없거나, 문법이 틀렸거나, 평가 중 오류(예: 숫자에 집계 함수)가 날 때
   */
  public <T> T readPath(String json, String path, Class<T> type) {
    try {
      return JsonPath.read(json, path);
    } catch (PathNotFoundException e) {
      throw new ApiCallException("응답에서 JSON 경로를 찾을 수 없습니다: " + path, e);
    } catch (InvalidPathException e) {
      // PathNotFoundException 이 InvalidPathException 의 하위 클래스라 반드시 위에서 먼저 잡는다
      throw new ApiCallException("JSON 경로 형식이 올바르지 않습니다: " + path, e);
    } catch (JsonPathException e) {
      // 평가 중 오류(예: 숫자에 $.total.max() 같은 집계 함수)도 Python 의 except Exception 처럼 감싸 부분 페이지 멈춤으로 보낸다
      throw new ApiCallException("JSON 경로를 읽을 수 없습니다: " + path, e);
    }
  }
}
