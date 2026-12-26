package com.smartfirehub.global.validation;

import java.util.regex.Pattern;

/**
 * 수정 요청 문자열 필드의 「생략은 되지만 비울 수는 없다」 검증 정규식의 단일 원본(WD-1079).
 *
 * <p>수정 DTO 는 null 을 「변경 없음」으로 받으므로 {@code @NotBlank} 를 쓸 수 없고, null 을 통과시키는 {@code @Pattern} 으로 빈
 * 값만 거른다. {@code (?U)} 가 없으면 Java 의 {@code \S} 가 ASCII 공백만 공백으로 보아, 한국어 입력기가 넣는 전각 공백(U+3000)·줄바꿈
 * 없는 공백(U+00A0)만으로 된 이름이 「글자가 있는」 값으로 통과했다(WD-1079 코드 리뷰). 저장 쿼리(WD-446)·차트·대시보드·API 연결·스마트 작업
 * 수정(WD-1080)이 같은 값을 쓴다 — 엔드포인트마다 공백 판정이 갈라지지 않게 하기 위해서다.
 *
 * <p>만들기 DTO(차트·대시보드·저장 쿼리, WD-1081)도 {@code @NotBlank} 옆에 같은 값을 붙인다 —
 * {@code @NotBlank}(String.isBlank) 는 U+3000 은 거르지만 NBSP 계열(U+00A0·U+2007·U+202F)은 글자로 보아, 만들기에서 받은
 * 이름을 수정에서 거르는 어긋남이 생겼다. 이 값을 바꾸면 만들기·수정 검증이 함께 바뀐다.
 *
 * <p>{@code @NotBlank}(String.isBlank) 와 {@code (?U)\S} 는 Unicode White_Space 만 공백으로 보아, 폭 없는
 * 문자(U+200B·U+2060·U+FEFF)만인 이름·SQL 이 글자로 통과했다(WD-1086) — {@code Cf} 도 제외한다. 이 값을 바꾸면 이름·SQL·프롬프트
 * 검증이 함께 바뀐다.
 *
 * <p>WD-1105: 「글자 없음」 집합을 더 넓혔다 — 화면엔 빈 이름인데 저장되던 값을 막는다. 공백({@code (?U)\s}) · Cf(서식) · Cc(제어 문자,
 * NUL 포함) · Mn/Me(홀로 쓰인 결합 문자·변이 선택자·둘러싸는 기호), 그리고 한글 채움 문자(U+115F·U+1160·U+3164·U+FFA0)와 점자
 * 빈칸(U+2800), 홀로 쓰인 서로게이트·배정 안 된 무시 코드 포인트다(집합과 이유는 {@link #NON_VISIBLE}). Mc(간격 결합 문자)는 글자와 함께 실제로
 * 보이는 모음 기호 등이므로 글자로 둔다. 웹 apps/firehub-web/src/lib/text-rules.ts 와 콘솔
 * apps/firehub-admin/src/lib/text-rules.ts 의 hasVisibleText, AI 에이전트
 * apps/firehub-ai-agent/src/graphrag/ontology-inference.ts 의 VISIBLE_TEXT 가 같은 판정을 따라야 한다 — 이 집합을
 * 바꾸면 셋도 함께 바꾼다(WD-1124, WD-2074, WD-2069).
 */
public final class TextRules {

  /**
   * 「보이는 글자가 아닌」 문자 모음(문자 클래스 안에 넣을 조각, WD-1105). 어노테이션 값에 쓰므로 컴파일 시간 상수여야 한다.
   * 백슬래시+u+16진수 4자리 표기는 정규식 엔진이 해석한다. Java 정규식에는 Default_Ignorable_Code_Point 속성이 없어 한글 채움
   * 문자(U+115F·U+1160·U+3164·U+FFA0)·점자 빈칸(U+2800)은 코드 포인트로 적었다.
   *
   * <p>{@code \p{Cs}}(홀로 쓰인 서로게이트 — DB 에 저장도 못 한다)와 배정 안 된 Default_Ignorable 코드 포인트 U+2065·U+FFF0-FFF8 도
   * 뺀다 — Cn 이라 Cf 에 안 걸리고, {@code \p{Cn}} 전체는 JDK 가 아직 모르는 새 글자를 거절할 수 있어 쓰지 않는다. 정상 서로게이트 쌍(이모지)은 한
   * 코드 포인트로 읽혀 글자로 남는다.
   *
   * <p>배정 안 된 14평면 무시 코드 포인트는 블록 전체(U+E0000-E0FFF)를 뺀다 — 배정된 태그·변이 선택자는 이미 Cf·Mn 이다(WD-1126).
   */
  private static final String NON_VISIBLE =
      "\\s\\p{Cf}\\p{Cc}\\p{Mn}\\p{Me}\\u115F\\u1160\\u3164\\uFFA0\\u2800"
          + "\\p{Cs}\\u2065\\uFFF0-\\uFFF8"
          + "\\x{E0000}-\\x{E0FFF}";

  /** 보이는 글자가 하나 이상 있는 값의 본문 — {@link #HAS_TEXT}·{@link #HAS_TEXT_OR_EMPTY} 가 같은 판정을 쓰게 한 곳에 둔다. */
  private static final String HAS_VISIBLE = ".*[^" + NON_VISIBLE + "].*";

  /**
   * 보이는 글자가 하나 이상 있다(공백·서식·제어·결합·채움 문자만이 아니다) — {@code @Pattern(regexp = HAS_TEXT)} 로 쓴다(null 은
   * 통과).
   */
  public static final String HAS_TEXT = "(?U)(?s)" + HAS_VISIBLE;

  /** 이름이 {@link #HAS_TEXT} 를 어겼을 때의 문구 — 만들기·수정 DTO 가 같은 문구를 쓰게 한 곳에 둔다(WD-1081). */
  public static final String NAME_BLANK_MESSAGE = "이름을 비울 수 없습니다.";

  /**
   * {@code @NotBlank} 와 같은 문구(ValidationMessages.properties)를 내게 하는 메시지 키(WD-2072).
   * {@code @NotBlank} 옆에 {@code @Pattern(regexp = HAS_TEXT)} 를 더한 칸은 보이지 않는 값도 빈 값과 같은 안내로 거절한다.
   */
  public static final String REQUIRED_MESSAGE = "{jakarta.validation.constraints.NotBlank.message}";

  /** 프롬프트가 {@link #HAS_TEXT} 를 어겼을 때의 문구 — 스마트 작업 만들기·수정 DTO 가 같은 문구를 쓰게 한 곳에 둔다(WD-1104). */
  public static final String PROMPT_BLANK_MESSAGE = "프롬프트를 비울 수 없습니다.";

  /** SQL 이 {@link #HAS_TEXT} 를 어겼을 때의 문구(WD-1081). */
  public static final String SQL_BLANK_MESSAGE = "SQL을 비울 수 없습니다.";

  /**
   * 폴더 이름이 {@link #HAS_TEXT_OR_EMPTY} 를 어겼을 때의 문구(WD-1086) — 선택 필드라 @Pattern 만 쓰는 folder 가 이 문구를
   * 쓴다. "" 는 「값 없음」이라 통과하므로 거절되는 값은 보이는 글자가 없는 비어 있지 않은 값이다.
   */
  public static final String FOLDER_BLANK_MESSAGE = "폴더 이름을 비울 수 없습니다.";

  /**
   * 선택 필드용 — 빈 문자열은 「값 없음」이라 허용하고, 비어 있지 않으면서 보이는 글자가 없는 값만 거절한다(WD-1086, WD-1105).
   *
   * <p>update 의 folder "" 는 「폴더 없음」 신호(WD-197)라 통과해야 한다 — {@link #HAS_TEXT} 는 글자를 하나 이상 요구해 "" 를
   * 거절한다. 끝을 {@code \A\z} 로 잡는 건 Java 정규식의 {@code $} 가 마지막 줄바꿈 앞에서도 맞아, "^$" 로는 "\n" 만인 값이 새어 들어가기
   * 때문이다.
   */
  public static final String HAS_TEXT_OR_EMPTY = "(?U)(?s)(\\A\\z|" + HAS_VISIBLE + ")";

  /**
   * NUL(U+0000)이 하나도 없는 값(WD-1125) — {@code @Pattern(regexp = NO_NUL, message = NUL_MESSAGE)} 로 쓴다(null 은 통과).
   * PostgreSQL text 는 0x00 을 거부해, 막지 않으면 DB 까지 가서야 어느 칸인지 모르는 400 이 났다. 검증 단계에서 칸 오류({@code
   * errors.<칸>})로 막고 서비스는 부르지 않는다. 탭·줄바꿈·CRLF 는 정상 값이라 통과한다. 백슬래시+u+16진수 표기는 정규식 엔진이 해석한다.
   */
  public static final String NO_NUL = "[^\\u0000]*";

  /** {@link #NO_NUL} 을 어겼을 때의 문구(WD-1125) — 모든 DTO 가 같은 문구를 쓰게 한 곳에 둔다. */
  public static final String NUL_MESSAGE = "보이지 않는 NUL 문자(U+0000)는 넣을 수 없습니다.";

  /** {@link #HAS_TEXT} 를 한 번 컴파일한 정규식 — 매번 컴파일하지 않도록 static final 로 둔다. */
  private static final Pattern HAS_TEXT_PATTERN = Pattern.compile(HAS_TEXT);

  /**
   * Java {@code (?U)\s} 와 같은 유니코드 공백 문자 집합(WD-1129) — U+0009-000D, U+0020, U+0085, U+00A0, U+1680,
   * U+2000-200A, U+2028, U+2029, U+202F, U+205F, U+3000. DB 의 이름 중복 비교가 {@code TRANSLATE(이름, 이 값,
   * {@link #EDGE_SPACE_AS_ASCII})} 로 ASCII 공백으로 바꾼 뒤 TRIM 하도록 쓴다(PG 의 TRIM 은 U+0020 만 걷는다). 정규식 대신
   * TRANSLATE 를 쓰는 건 PG·Tibero 모두 같은 시그니처로 지원하기 때문이다. 이 집합을 바꾸면 TextRulesTest 의 전수 비교가 깨져 알려 준다.
   */
  public static final String EDGE_SPACE_CHARS =
      "\t\n\u000B\f\r\u0020\u0085\u00A0\u1680"
          + "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A"
          + "\u2028\u2029\u202F\u205F\u3000";

  /**
   * {@link #EDGE_SPACE_CHARS} 와 같은 길이의 U+0020 문자열(WD-1129) — TRANSLATE 의 세 번째 인자. 길이가 다르면 PG 는 남는
   * 문자를 지워 버리므로 같은 길이여야 하고, 상수 시험이 이를 고정한다.
   */
  public static final String EDGE_SPACE_AS_ASCII = " ".repeat(EDGE_SPACE_CHARS.length());

  /**
   * {@link #EDGE_SPACE_CHARS} 중 ASCII(U+0080 미만) 6자(WD-1162) — 비 UTF8 PG 에서 PgEdgeSpaceChars 가 물러서는 집합(제약은 그
   * 클래스 참고). 걸러 만들어 항상 부분집합이다.
   */
  public static final String ASCII_EDGE_SPACE_CHARS =
      EDGE_SPACE_CHARS
          .chars()
          .filter(c -> c < 0x80)
          .collect(StringBuilder::new, StringBuilder::appendCodePoint, StringBuilder::append)
          .toString();

  /**
   * 앞뒤 유니코드 공백을 걷어낸다(WD-1085). {@code String.strip()} 은 NBSP(U+00A0) 를 공백으로 보지 않아 {@link #HAS_TEXT}
   * 와 판정이 갈라지므로 같은 {@code (?U)\s} 기준({@link #EDGE_SPACE_CHARS})을 쓴다. null 은 null(수정 요청의 「변경 없음」).
   *
   * <p>정규식({@code ^\s+|\s+$})을 쓰지 않고 양끝에서 훑는다 — {@code \s+$} 는 값 가운데의 긴 공백마다 뒤를 다시 훑어 제곱 시간이
   * 걸리고, 이름은 길이 상한을 보기 전에 다듬으므로 요청 하나가 서버를 오래 붙잡을 수 있었다(WD-2070).
   */
  public static String strip(String value) {
    if (value == null) {
      return null;
    }
    int start = 0;
    int end = value.length();
    while (start < end && EDGE_SPACE_CHARS.indexOf(value.charAt(start)) >= 0) {
      start++;
    }
    while (end > start && EDGE_SPACE_CHARS.indexOf(value.charAt(end - 1)) >= 0) {
      end--;
    }
    // 걷을 것이 없으면 substring 이 원래 문자열을 그대로 돌려준다.
    return value.substring(start, end);
  }

  /**
   * 값에 공백(전각·NBSP 포함)·Cf 가 아닌 글자가 하나 이상 있는지(WD-1103).
   *
   * <p>{@link #HAS_TEXT} 와 같은 판정을 코드에서 쓰게 한다 — 저장소의 「빈 값이면 NULL」, 폴더 목록 걸러 내기가 각자 {@code
   * String.isBlank()} 를 쓰면 Cf(폭 없는 문자)만인 값을 서로 다르게 본다(WD-1086 후속). null 은 글자가 없으므로 false.
   */
  public static boolean hasText(String value) {
    return value != null && HAS_TEXT_PATTERN.matcher(value).matches();
  }

  /**
   * 보이는 글자가 없는 값({@link #hasText} 가 false — 공백·NBSP·전각 공백·Cf 등뿐)을 null 로, 아니면 그대로 돌려준다(WD-1161).
   *
   * <p>저장 쿼리·차트·대시보드의 설명·폴더를 저장할 때 「값 없음」을 NULL 한 가지로 맞춘다 — 갱신 API 는 null 을 「변경 없음」, 빈 문자열을
   * 「비움」으로 받으므로 저장 직전에 쓴다. jOOQ·MyBatis 저장소가 각자 복사본을 두면 판정이 갈려 계약 시험이 어긋나므로 이 한 곳만 쓴다.
   */
  public static String textOrNull(String value) {
    return hasText(value) ? value : null;
  }

  /**
   * 이름 안팎의 모든 유니코드 공백 문자를 ASCII 공백으로 바꾼다(WD-1129) — API 연결 중복 SQL 의 TRANSLATE 비교와 같은 기준의 잠금 키를 만들 때 쓴다.
   * null 은 null.
   */
  public static String spacesToAscii(String value) {
    if (value == null) {
      return null;
    }
    StringBuilder sb = new StringBuilder(value.length());
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      sb.append(EDGE_SPACE_CHARS.indexOf(c) >= 0 ? ' ' : c);
    }
    return sb.toString();
  }

  private TextRules() {}
}
