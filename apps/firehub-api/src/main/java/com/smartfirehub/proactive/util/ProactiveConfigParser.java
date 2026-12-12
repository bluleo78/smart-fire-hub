package com.smartfirehub.proactive.util;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * Proactive Job config JSONB 파싱 유틸리티.
 *
 * <p>구 형식: { "channels": ["CHAT", "EMAIL"], "targets": "ALL" } 신 형식: { "channels": [{ "type":
 * "CHAT", "recipientUserIds": [1, 2] }, { "type": "EMAIL", "recipientEmails": ["a@b.com"] }] }
 *
 * <p>두 형식 모두 하위 호환하여 파싱한다.
 */
public class ProactiveConfigParser {

  // RFC 5322 간략 검증 패턴
  private static final Pattern EMAIL_PATTERN = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

  /**
   * 지원되는 전달 채널 타입 화이트리스트 (#594).
   *
   * <p>실제 {@code DeliveryChannel} 구현체가 존재하는 채널만 등록한다. 이 목록에 없는 채널(예: "SMS")로 job을 생성/수정하면 스케줄대로
   * 실행되어도 어떤 채널로도 전달되지 않고 조용히 사라지는 "성공한 것처럼 보이는 무동작" 결함이 되므로, API 계층에서 저장 이전에 즉시 거부한다. WEBHOOK은 별도
   * 트리거 로직으로 처리되지만 config.channels 표기 자체는 허용한다.
   */
  private static final Set<String> SUPPORTED_CHANNEL_TYPES = Set.of("CHAT", "EMAIL", "WEBHOOK");

  /** 채널별 수신자 설정 레코드. */
  public record ChannelConfig(
      String type, List<Long> recipientUserIds, List<String> recipientEmails, boolean attachPdf) {}

  /** 채널이 지정되지 않은 작업의 읽기 기본값 — 수신자 미지정(= 작업 주인)의 채팅 하나(WD-1480). */
  private static final List<ChannelConfig> DEFAULT_CHANNELS =
      List.of(new ChannelConfig("CHAT", List.of(), List.of(), false));

  /**
   * config JSONB에서 채널 설정 목록 파싱.
   *
   * <p>채널 type 은 읽을 때 trim + 대문자로 정규화한다(저장값은 그대로). 아웃박스 경로(매퍼)는 대소문자를 구분하지 않고 직접 발송 경로는 구분해
   * `"email"` 같은 저장값을 서로 다르게 보던 결함(WD-1471)을, 두 경로가 같은 규칙으로 읽게 해 막는다.
   *
   * <p>정규화 뒤 빈 type 항목도 type "" 로 그대로 돌려준다(WD-1477) — 항목이 있었는데 사라지면 「채널 없음」과 구별되지 않기 때문이다.
   *
   * <p>채널이 없다는 모든 표기(config null·channels 키 없음·값 null·빈 목록)는 작업 주인에게 채팅({@code CHAT})만 보내는 항목 하나로
   * 읽는다 (WD-1480). 아웃박스 경로(매퍼)와 직접 발송 경로가 예전에는 「채널 없음」을 각각 「아무 데도 안 보냄」·「모든 채널로 보냄」으로 달리 읽었다 — 한
   * 곳(읽기)에서 기본값을 정해 두 경로가 같은 규칙을 보게 한다. 목록이 아닌 값이나 읽을 항목이 하나도 없는 목록은 기본값을 붙이지 않고 어느 채널에도 맞지
   * 않는 type "" 자리 항목 하나로 읽어 아무 데도 보내지 않는다(WD-1478·1479).
   *
   * @param config job.config() 맵
   * @return 채널 설정 목록. 채널이 없으면 작업 주인에게 채팅 하나(CHAT). channels 가 목록이 아니거나 읽을 항목이 하나도 없으면 type "" 자리 항목
   *     하나(WD-1477·1478·1479).
   */
  public static List<ChannelConfig> parseChannels(Map<String, Object> config) {
    return parseRaw(config).stream()
        .map(
            c ->
                new ChannelConfig(
                    normalizeType(c.type()),
                    c.recipientUserIds(),
                    c.recipientEmails(),
                    c.attachPdf()))
        // 빈 type 도 걸러내지 않고 "" 항목으로 남긴다(WD-1477). 걸러내면 빈 type 뿐인 config 가 「channels 없음」과
        // 같아져 runner 가 필터 없음으로 보고 모든 채널에 발송한다 — 빈 type 은 어느 채널에도 맞지 않는 항목이어야 한다.
        .toList();
  }

  /**
   * 저장 요청 검증: config 의 채널 type 을 <b>원문 그대로</b> 화이트리스트에 대조한다(WD-1471).
   *
   * <p>읽기는 대소문자를 가리지 않지만 저장은 대문자 정식 표기만 받는다 — "email" 을 그대로 저장하면 웹 편집기(대소문자를 구분하는 enum·비교)가 그 채널을 못
   * 알아봐 체크가 풀리고 저장 때 검증이 실패하는 등 어긋난다. 호출부가 정규화된 getter 를 잘못 골라 이 검증이 느슨해지지 않게 원문 추출과 검증을 한 곳에 둔다.
   */
  public static void validateConfigChannelTypes(Map<String, Object> config) {
    if (config == null) return;
    Object channelsObj = config.get("channels");
    // 키가 없거나 null 이면 채널 미지정으로 본다(기존 동작). 그 밖의 목록 아닌 값은 읽기에서 채널이 없는 것으로 취급돼 아무 데도 발송되지 않으므로(기본 채팅도
    // 붙지 않는다) 거부한다.
    if (channelsObj == null) return;
    if (!(channelsObj instanceof List<?> list)) {
      // 메시지에는 값 대신 형식 이름만 담는다 — 큰 입력이 응답·로그에 그대로 실리지 않게(WD-1490)
      throw new IllegalArgumentException(
          "channels 는 목록이어야 합니다 (받은 형식: " + typeName(channelsObj) + ")");
    }
    // 왜: 읽기 경로(parseRaw)는 첫 원소의 모양으로 형식을 고르고 나머지·type 없는 항목을 조용히 건너뛴다.
    // 검증이 같은 규칙을 따라 하면 틀린 항목이 그대로 저장되므로, 여기서는 모든 원소를 직접 보고 형식이 섞인 목록도 거부한다.
    List<String> types = new ArrayList<>();
    boolean hasString = false;
    boolean hasMap = false;
    for (Object element : list) {
      if (element instanceof String s) {
        hasString = true;
        types.add(s);
      } else if (element instanceof Map<?, ?> m && m.get("type") instanceof String t) {
        hasMap = true;
        types.add(t);
      } else {
        throw new IllegalArgumentException(
            "채널 항목은 문자열이거나 문자열 type 을 가진 객체여야 합니다 (받은 형식: " + typeName(element) + ")");
      }
    }
    if (hasString && hasMap) {
      throw new IllegalArgumentException("channels 는 문자열 목록이거나 객체 목록이어야 하며 두 형식을 섞을 수 없습니다");
    }
    validateChannelTypes(types);
  }

  /**
   * 저장 요청 config 의 검증 진입점 — 만들기·수정이 함께 쓴다(WD-1476).
   *
   * <p>순서가 뜻을 가진다: 원문 그대로 채널 type(WD-1471·1474) → 받는 사람 필드 모양 → 그 뒤에야 파싱해 이메일 형식을 본다. 모양 검사를
   * 파싱 뒤로 미루면 읽기가 틀린 값을 조용히 버린 뒤라 잡지 못한다.
   */
  public static void validateConfigForSave(Map<String, Object> config) {
    validateConfigChannelTypes(config);
    validateConfigRecipientShapes(config);
    validateConfigAttachPdfShapes(config);
    parseChannels(config).stream()
        .flatMap(ch -> ch.recipientEmails().stream())
        .forEach(ProactiveConfigParser::validateEmail);
  }

  /**
   * 저장 요청 검증: 신 형식 채널 항목의 받는 사람 필드({@code recipientUserIds}·{@code recipientEmails}) 모양을
   * 본다(WD-1476).
   *
   * <p>읽기({@link #parseRaw})는 목록이 아닌 받는 사람 필드를 없는 것으로, 틀린 원소를 건너뛰어 읽으므로(WD-1479) 그런 값이 저장되면 실행 때
   * 지정한 수신자가 조용히 빠진다(그 전에는 캐스트 예외로 500) — 저장 때 400 으로 막는다. 필드 부재·명시적 null·빈 목록·구 형식(문자열) 채널은 기존대로
   * 통과한다. 채널 type 검증({@link #validateConfigChannelTypes})과 관심사가 달라 메서드를 나누고, {@link #validateConfigForSave} 가 둘을 연달아 부른다.
   */
  public static void validateConfigRecipientShapes(Map<String, Object> config) {
    if (config == null) return;
    Object channelsObj = config.get("channels");
    if (channelsObj == null) return;
    // 목록이 아니면 validateConfigChannelTypes 가 이미 거부한다 — 중복 메시지를 피하러 여기서는 넘긴다
    if (!(channelsObj instanceof List<?> list)) return;
    for (Object element : list) {
      // 구 형식(문자열) 항목에는 받는 사람 필드가 없다
      if (!(element instanceof Map<?, ?> channel)) continue;
      // 사용자 id 는 정수만 — 1.5 같은 실수는 읽기(longValue)가 잘라 엉뚱한 사용자에게 보낸다
      validateRecipientShape(channel, "recipientUserIds", ProactiveConfigParser::isIntegralId);
      validateRecipientShape(channel, "recipientEmails", String.class::isInstance);
    }
  }

  /**
   * 저장 요청 검증: 신 형식 채널 항목의 {@code attachPdf} 모양을 본다(WD-1490).
   *
   * <p>읽기({@link #parseRaw})는 불리언 true 만 PDF 첨부로 보고 "true"·1 같은 값은 조용히 false 로 읽으므로, 그런 값이 저장되면 PDF
   * 첨부 요청이 말없이 빠진다 — 저장 때 400 으로 막는다. 키 없음·null 은 통과하고 구 형식(문자열) 항목에는 해당 없다.
   */
  public static void validateConfigAttachPdfShapes(Map<String, Object> config) {
    if (config == null) return;
    // 목록이 아닌 channels 는 validateConfigChannelTypes 가 이미 거부한다
    if (!(config.get("channels") instanceof List<?> list)) return;
    for (Object element : list) {
      if (element instanceof Map<?, ?> channel) validateAttachPdfShape(channel);
    }
  }

  /** 채널 항목 하나의 attachPdf 검사 — null·부재는 허용, 불리언이 아니면 형식 이름만 담아 거부한다. */
  private static void validateAttachPdfShape(Map<?, ?> channel) {
    Object value = channel.get("attachPdf");
    if (value == null || value instanceof Boolean) return;
    throw new IllegalArgumentException(
        "attachPdf 는 true 또는 false 여야 합니다 (받은 형식: " + typeName(value) + ")");
  }

  /**
   * 받는 사람 필드 하나의 모양 검사(WD-1476).
   *
   * <p>null·부재는 허용(기존 동작), 목록이 아니면 「목록」 예외, 원소가 기대 모양({@code validElement})이 아니면 「원소」 예외를 던진다 —
   * 메시지 단어는 각 시험의 {@code hasMessageContaining} 이 잡는다.
   */
  private static void validateRecipientShape(
      Map<?, ?> channel, String field, Predicate<Object> validElement) {
    Object value = channel.get(field);
    if (value == null) return;
    if (!(value instanceof List<?> items)) {
      // 메시지에는 값 대신 형식만 담는다 — 큰 입력이 응답·로그에 그대로 실리지 않게
      throw new IllegalArgumentException(
          "받는 사람 필드는 목록이어야 합니다: " + field + " (받은 형식: " + typeName(value) + ")");
    }
    for (Object item : items) {
      // 원소가 틀리면 읽기가 조용히 버리므로(수신자 누락) 저장 때 즉시 거부한다
      if (!validElement.test(item)) {
        throw new IllegalArgumentException(
            "받는 사람 필드 목록의 원소 형식이 틀립니다: " + field + " (받은 형식: " + typeName(item) + ")");
      }
    }
  }

  /** 오류 메시지용 값 형식 이름 — null 이면 "null". */
  private static String typeName(Object value) {
    return value == null ? "null" : value.getClass().getSimpleName();
  }

  /**
   * 사용자 id 원소로 받을 값인지 — JSON 정수가 역직렬화된 정수 타입(Integer·Long·Short·Byte)만 받는다(WD-1476).
   *
   * <p>실수(1.5)나 long 범위를 넘는 큰 수(BigInteger)는 읽기의 {@code longValue()} 가 값을 바꿔 다른 사용자 id 가 되므로 거부한다. 읽기
   * 규칙({@link #parseUserIds})을 바꾸면 이 판정도 함께 맞춘다.
   */
  private static boolean isIntegralId(Object item) {
    return item instanceof Integer
        || item instanceof Long
        || item instanceof Short
        || item instanceof Byte;
  }

  /**
   * type 을 정규화하지 않고 받은 그대로 파싱한다. 목록은 원소마다 자기 형식(String 구 형식, Map 신 형식)으로 읽는다(WD-1479) — 첫 원소로 형식을
   * 고르면 섞인 목록에서 다른 형식의 채널이 조용히 빠졌다. type 이 없는(null) 항목과 String·Map 이 아닌 원소는 건너뛴다.
   *
   * <p>config null·channels 키 없음·null·빈 목록이면 작업 주인의 채팅 하나(WD-1480). 목록이 아닌 값이거나(WD-1479) 비어 있지 않은 목록인데 읽을 수
   * 있는 항목이 하나도 없으면(WD-1478) type "" 자리 항목 하나를 돌려줘 아무 데도 보내지 않는다.
   */
  private static List<ChannelConfig> parseRaw(Map<String, Object> config) {
    // 왜 읽기에서 기본값을 정하나: 채널이 없는 작업을 두 발송 경로가 서로 다르게 읽던 불일치(WD-1480)를 한 규칙으로 없애기 위해서다.
    if (config == null) return DEFAULT_CHANNELS;
    Object channelsObj = config.get("channels");
    // 키가 없거나 null 이거나 빈 목록이면 작업 주인에게 채팅만 보낸다(WD-1480).
    if (channelsObj == null) return DEFAULT_CHANNELS;
    // 목록이 아닌 값(문자열·맵 등)은 기본값을 붙이지 않고 어느 채널에도 맞지 않는 자리 항목으로 읽는다 — 저장 검증(WD-1474)이 막는 입력이다(WD-1479).
    if (!(channelsObj instanceof List<?> list)) return List.of(placeholder());
    if (list.isEmpty()) return DEFAULT_CHANNELS;

    List<ChannelConfig> result = new ArrayList<>();
    for (Object element : list) {
      if (element instanceof String type) {
        // 구 형식: ["CHAT", "EMAIL"]
        result.add(new ChannelConfig(type, List.of(), List.of(), false));
      } else if (element instanceof Map<?, ?> map) {
        // 신 형식: [{ type: "CHAT", recipientUserIds: [...], recipientEmails: [...], attachPdf: true
        // }]
        String type = map.get("type") != null ? map.get("type").toString() : null;
        if (type == null) continue;

        List<Long> userIds =
            parseUserIds(map.get("recipientUserIds") instanceof List<?> l ? l : null);
        List<String> emails =
            parseEmails(map.get("recipientEmails") instanceof List<?> l ? l : null);
        boolean attachPdf = Boolean.TRUE.equals(map.get("attachPdf"));
        result.add(new ChannelConfig(type, userIds, emails, attachPdf));
      }
    }

    // 읽을 수 있는 항목이 하나도 없으면 빈 목록 대신 자리 항목을 남겨 아무 데도 보내지 않게 한다(WD-1478).
    if (result.isEmpty()) return List.of(placeholder());

    return Collections.unmodifiableList(result);
  }

  /** 어느 채널에도 맞지 않는 type "" 자리 항목. */
  private static ChannelConfig placeholder() {
    return new ChannelConfig("", List.of(), List.of(), false);
  }

  /** 특정 채널 타입의 설정을 반환. 없으면 Optional.empty(). */
  public static Optional<ChannelConfig> getChannelConfig(
      Map<String, Object> config, String channelType) {
    return parseChannels(config).stream().filter(ch -> ch.type().equals(channelType)).findFirst();
  }

  /** 채널 타입 문자열 목록 반환. 기존 getConfigChannels() 대체. 구/신 형식 모두 처리. */
  public static List<String> getChannelTypes(Map<String, Object> config) {
    return parseChannels(config).stream().map(ChannelConfig::type).toList();
  }

  /** 이메일 형식 검증. 잘못된 형식이 있으면 IllegalArgumentException 발생. */
  public static void validateEmails(List<String> emails) {
    if (emails == null) return;
    for (String email : emails) {
      validateEmail(email);
    }
  }

  /** 단일 이메일 형식 검증. 잘못된 형식이면 IllegalArgumentException 발생. */
  public static void validateEmail(String email) {
    if (email == null || !EMAIL_PATTERN.matcher(email).matches()) {
      throw new IllegalArgumentException("잘못된 이메일 형식입니다: " + describeValueForMessage(email));
    }
  }

  /**
   * 채널 타입 화이트리스트 검증 (#594). 구/신 형식 모두에서 파싱된 타입 문자열 목록을 받아 지원되지 않는 타입이 하나라도 있으면
   * IllegalArgumentException을 던진다. AI 에이전트(smart-job-manager)가 프롬프트 규칙을 우회해 임의 채널 문자열("SMS" 등)을 그대로
   * 전달하더라도, 서버 저장 이전에 여기서 최종 차단된다.
   */
  public static void validateChannelTypes(List<String> channelTypes) {
    if (channelTypes == null) return;
    for (String type : channelTypes) {
      if (type == null || !SUPPORTED_CHANNEL_TYPES.contains(type)) {
        throw new IllegalArgumentException(
            "지원하지 않는 전달 채널입니다: "
                + describeValueForMessage(type)
                + " (지원 채널: "
                + String.join(", ", SUPPORTED_CHANNEL_TYPES)
                + ")");
      }
    }
  }

  /**
   * 오류 메시지용 값 정리 — 40자를 넘으면 앞 40자 + "…" 로 줄인 뒤(이스케이프 전 원문 기준, 큰 입력이 응답·로그에 실리지 않게, WD-1490),
   * 제어문자·줄구분 등 출력 불가 문자는 이스케이프해 로그에 가짜 줄이 끼어들지 않게 한다(WD-1494).
   */
  private static String describeValueForMessage(String value) {
    if (value == null) return null;
    // 40 은 UTF-16 단위가 아니라 코드 포인트 기준 — 이모지 같은 보조 평면 문자의 서로게이트 쌍을 가르지 않게 한다
    String cut =
        value.codePointCount(0, value.length()) > 40
            ? value.substring(0, value.offsetByCodePoints(0, 40)) + "…"
            : value;
    StringBuilder sb = new StringBuilder();
    cut.codePoints()
        .forEach(
            cp -> {
              if (cp == '\n') sb.append("\\n");
              else if (cp == '\r') sb.append("\\r");
              else if (cp == '\t') sb.append("\\t");
              else if (Character.isISOControl(cp)
                  || Character.getType(cp) == Character.LINE_SEPARATOR
                  || Character.getType(cp) == Character.PARAGRAPH_SEPARATOR
                  || Character.getType(cp) == Character.FORMAT) {
                sb.append(String.format("\\u%04x", cp));
              } else {
                sb.appendCodePoint(cp);
              }
            });
    return sb.toString();
  }

  /** 채널 type 정규화: null 은 null, 그 외는 trim 후 대문자(Locale.ROOT — 로케일에 따라 달라지지 않게). */
  private static String normalizeType(String raw) {
    return raw == null ? null : raw.trim().toUpperCase(Locale.ROOT);
  }

  private static List<Long> parseUserIds(List<?> raw) {
    if (raw == null) return List.of();
    List<Long> result = new ArrayList<>();
    for (Object item : raw) {
      if (item instanceof Number n) {
        result.add(n.longValue());
      }
    }
    return Collections.unmodifiableList(result);
  }

  private static List<String> parseEmails(List<?> raw) {
    if (raw == null) return List.of();
    List<String> result = new ArrayList<>();
    for (Object item : raw) {
      if (item instanceof String s) {
        result.add(s);
      }
    }
    return Collections.unmodifiableList(result);
  }
}
