package com.smartfirehub.apiconnection.service;

import com.smartfirehub.global.util.ExactJsonMapper;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import tools.jackson.core.JacksonException;
import tools.jackson.core.JsonParser;
import tools.jackson.core.JsonToken;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;
import tools.jackson.databind.node.StringNode;

/**
 * API 키를 쿼리 파라미터로 보내는 인증(API_KEY + placement=query)에서, 실제 호출 URL 과 화면·응답에 내보낼 표시용 URL 을 함께 만들고 비밀값을
 * 가리는 유틸(WD-177).
 *
 * <p><b>왜 필요한가.</b> 예전에는 「테스트」 결과의 {@code requestUrl}·API_CALL 미리보기의 {@code resolvedUrl} 이 키를 붙인 호출
 * URL 그대로여서 {@code ?serviceKey=<키 원문>} 이 응답·화면·AI 챗으로 나갔다. 다른 화면(maskedAuthConfig)은 {@code
 * ****9876} 으로 가리는데 여기만 드러났다. 호출 URL 과 표시 URL 을 <b>같은 빌더 입력</b>에서 만들고 인증 파라미터 값만 {@link
 * #maskSecret} 으로 바꿔, 인코딩 전 원문이든 인코딩된 형태든 표시 URL 에는 남지 않게 한다(완성된 URL 에서 문자열 치환을 하면 인코딩 형태가 달라 놓친다).
 *
 * <p><b>인증 키 인코딩(WD-182).</b> 호출 URL 의 인증 파라미터 값은 {@link QueryApiKeyEncoding#encode} 로 한 번만 인코딩한다 —
 * 이미 인코딩된 키({@code abc%2Bd%3D%3D})는 그대로, 디코딩 키({@code abc+d==})는 {@code abc%2Bd%3D%3D} 로 같은 바이트가
 * 나간다. 연결 테스트·상태 점검·미리보기·Java 실행기가 모두 이 빌더를 거치므로 규칙이 한 곳에 있다. 예전에는 값을 그대로 {@code build(true)} 에 넣어
 * 디코딩 키({@code = 공백 한글})는 URL 을 만들지 못했고, {@code +} 는 서버가 공백으로 읽었다.
 *
 * <p><b>정적·페이지네이션 쿼리 파라미터 인코딩(WD-200).</b> 붙이는 파라미터의 이름·값은 인증 키와 똑같이 {@link
 * QueryApiKeyEncoding#encode} 로 한 번만 인코딩한다. 예전에는 값을 그대로 {@code build(true)} 에 넣어, 이미 인코딩된 값({@code
 * abc%2Bd%3D%3D})은 그대로 나가고 생 값({@code = 공백 한글})은 「URL 인코딩해 넣으세요」로 거부했다. 그런데 운영 실행(Python 실행기)은 같은
 * 값을 httpx 로 다시 인코딩해 {@code %252B} 로 보내 미리보기는 되는데 실행은 인증에 실패했다. 이제 미리보기·Java 실행기·Python 실행기({@code
 * _build_request_url})가 같은 규칙으로 같은 바이트를 보낸다(공용 사례 표 {@code
 * fixtures/query-param-encoding-vectors.json}). 인증 파라미터는 같은 이름의 정적 파라미터가 있어도 하나만, 맨 끝에 붙인다(Python
 * {@code _apply_resolved_auth} 와 같은 순서).
 *
 * <p><b>URL 을 만들 수 없을 때.</b> 기준 URL(경로·이미 붙어 있던 쿼리)은 예전처럼 다시 인코딩하지 않는다. 호출용 URL 은 Spring {@code
 * build(true)} 대신 문자열로 이어 {@code java.net.URI} 로 검사한다(WD-991) — 쿼리 값 속 {@code =} 는 실행기(httpx)처럼
 * 날것으로 받는다. 제어 문자·공백, 잘못된 {@code %}·authority 는 {@code URISyntaxException}(그 메시지엔 값 원문이 실린다)이고,
 * 호출자가 미리 인코딩하지 않아 남은 경로·쿼리의 비ASCII 문자와 쿼리의 {@code [ ]} 는 따로 거절한다. 이 예외가 400 응답·실행 기록·로그로 나가지 않도록
 * 원문을 담지 않은 고정 문구의 {@link InvalidRequestUrlException} 으로 바꾼다(원인 예외를 cause 로 잇지 않는다 — 원인 사슬을 따라가 근본
 * 원인 메시지를 쓰는 분류기가 다시 원문을 꺼내기 때문이다).
 */
public final class AuthQueryMasker {

  /** 가린 값의 접두. maskedAuthConfig({@code EncryptionService.maskValue})와 같은 형식이다. */
  static final String MASK_PREFIX = "****";

  /** 자유 문장에서 비밀값을 찾아 지울 최소 길이 — 너무 짧은 값을 지우면 문장의 평범한 글자까지 지워진다. */
  private static final int MIN_SCRUB_LENGTH = 4;

  private AuthQueryMasker() {}

  /**
   * 비밀값을 {@code ****} + 끝 4자로 가린다. 4자 미만이면 {@code ****}. maskedAuthConfig 가 쓰는 형식과 같아야 하므로 {@code
   * EncryptionService.maskValue} 가 이 메서드를 그대로 부른다(형식을 한 곳에서만 정한다).
   */
  public static String maskSecret(String value) {
    if (value == null || value.length() < 4) {
      return MASK_PREFIX;
    }
    return MASK_PREFIX + value.substring(value.length() - 4);
  }

  /**
   * 값이 가린 형식({@code ****…})으로 시작하는지. 요청 authConfig 의 가린 값 판정은 앞뒤 공백·「Bearer 」 를 먼저 떼는 {@link
   * AuthConfigValidator#isMaskedSecret} 을 쓴다(WD-639) — 이 메서드를 원값에 바로 쓰면 「Bearer ****…」 를 놓친다.
   */
  static boolean isMasked(String value) {
    return value != null && value.startsWith(MASK_PREFIX);
  }

  /**
   * 호출용 URL 과 표시용 URL 을 함께 만든다.
   *
   * @param url 쿼리를 붙일 기준 URL(이미 쿼리가 있어도 된다)
   * @param queryParams 붙일 쿼리 파라미터(순서 유지). 인증 파라미터가 이미 들어 있으면 그 값을 가린다
   * @param authParamName 인증 쿼리 파라미터 이름(null 이면 가릴 것 없음)
   * @param authSecret 인증 쿼리 파라미터 값(키 원문)
   * @throws InvalidRequestUrlException 기준 URL(경로·원래 쿼리)에 URL 에 그대로 쓸 수 없는 문자가 있어 호출 URL 을 만들 수 없을
   *     때(문구에 원문 없음). 붙이는 파라미터의 이름·값은 {@link QueryApiKeyEncoding#encode} 로 인코딩하므로 원인이 되지
   *     않는다(WD-182·WD-200)
   */
  public static AuthQueryUrls build(
      String url, Map<String, String> queryParams, String authParamName, String authSecret) {
    Map<String, String> params = queryParams != null ? queryParams : Map.of();

    // 붙일 순서(WD-200): 인증 파라미터가 아닌 것은 받은 순서대로, 인증 파라미터는 맨 끝 하나. 호출자가 같은 이름의 정적 파라미터 자리에 키를
    // 덮어 넣으면(LinkedHashMap.put) 그 자리에 남는데, Python 실행기는 맨 끝에 붙이므로 여기서 순서를 맞춘다.
    Map<String, String> ordered = new LinkedHashMap<>();
    params.forEach(
        (name, value) -> {
          if (authParamName == null || !authParamName.equals(name)) ordered.put(name, value);
        });
    boolean hasAuth = authParamName != null && params.containsKey(authParamName);
    if (hasAuth) {
      ordered.put(authParamName, params.get(authParamName));
    }

    // 호출용: 이름·값을 모두 공용 규칙으로 한 번 인코딩한다(인증 키 WD-182, 정적·페이지네이션 파라미터 WD-200). 인코딩한 조각은 비예약 문자와
    // %XX 로만 이뤄지므로, 아래 검사에서 거절되는 것은 기준 URL 자체가 잘못된 경우뿐이다.
    // WD-991: 기준 쿼리 값 속 '='(예: serviceKey=abc+d== 의 Base64 패딩)는 실행기(httpx)처럼 날것으로 받는다. 그래서 호출용 URL
    // 은
    // 문자열로 직접 잇고 java.net.URI 로 검사하며, 비ASCII·쿼리 대괄호는 따로 거절한다. 프래그먼트는 서버로 가지 않으니 먼저 뗀다.
    String base = stripFragment(url);
    String separator = querySeparator(base, !ordered.isEmpty());
    List<String> callPairs = new ArrayList<>();
    List<String> displayPairs = new ArrayList<>();
    ordered.forEach(
        (name, value) -> {
          String encodedName = encodeParam(name);
          String encodedValue = encodeParam(value);
          callPairs.add(encodedName + "=" + encodedValue);
          // 표시용: 같은 조각에서 인증 파라미터 값만 가린 값으로 바꾼다 — 나머지는 실제로 보내는 형태 그대로 보인다(WD-200). WD-991 리뷰:
          // 예전엔 표시 URL 만 Spring 빌더로 만들어 같은 이름 묶기·빈 '&&' 버리기로 보낸 URL 과 순서·모양이 달랐다.
          displayPairs.add(
              encodedName
                  + "="
                  + (hasAuth && authParamName.equals(name)
                      ? maskSecret(authSecret)
                      : encodedValue));
        });
    String callUrl = base + separator + String.join("&", callPairs);
    // 기준 URL 의 사용자 정보 비밀번호(WD-681)와 주소에 직접 쓴 쿼리 비밀(WD-1999)은 표시 URL 을 쓰는 곳마다 따로 가리지 않게 여기서
    // 가린다. 붙이는 파라미터(스텝에 직접 적은 정적 값)는 가리지 않으므로 기준 URL 에만 적용한다. 혹시 기준 URL 자체에 인증 키가 있으면 그것도
    // 지운다(방어). 표시 URL 은 검사하지 않는다 — 가린 값의 끝 4자에 '=' 나 잘린 '%3' 가 있어도 만들어진다.
    String displayUrl =
        scrubSecret(
            BaseUrlQuerySecrets.maskAll(base) + separator + String.join("&", displayPairs),
            authSecret);
    parseCallUri(callUrl);
    return new AuthQueryUrls(callUrl, displayUrl);
  }

  /**
   * 호출용 URL 을 검사해 {@link URI} 로 만든다 — {@link #build} 와 {@link AuthQueryUrls#callUri} 가 함께 쓰는 검사 한
   * 곳(WD-991 리뷰). 쿼리 인증이 아니어서 build 를 거치지 않은 URL(연결 테스트 헬스체크 등)도 같은 문구로 거절되게 한다.
   *
   * <ul>
   *   <li>{@code java.net.URI} 가 해석하지 못하면(제어 문자·공백·잘못된 {@code %}·authority) 거절한다 — 그 예외 메시지엔 값 원문이
   *       실려 원인 예외를 버리고 cause 도 잇지 않는다(클래스 설명 참고).
   *   <li>인코딩 안 된 비ASCII 호스트({@code https://소방.kr})는 java.net.URI 가 레지스트리 authority 로 받아 뒤에서 다른 문구로
   *       실패하므로 여기서 거절한다(예전 build(true) 와 같게). IPv6 대괄호는 ASCII 라 걸리지 않는다.
   *   <li>경로·쿼리의 날것 비ASCII 와 쿼리의 {@code [ ]} 는 java.net.URI 가 받지만 예전 build(true) 는 거절했다 — 호출자는
   *       RequestUrlEncoding 으로 미리 인코딩하므로 그대로 남은 것은 거절한다.
   * </ul>
   */
  private static URI parseCallUri(String callUrl) {
    URI parsed;
    try {
      parsed = new URI(callUrl);
    } catch (URISyntaxException e) {
      throw new InvalidRequestUrlException();
    }
    if (hasUnencoded(parsed.getRawAuthority(), false)
        || hasUnencoded(parsed.getRawPath(), false)
        || hasUnencoded(parsed.getRawQuery(), true)) {
      throw new InvalidRequestUrlException();
    }
    return parsed;
  }

  /**
   * 인코딩되지 않은 글자가 남았는지 — U+0080 이상(한글 등), 쿼리면 날것 대괄호도(WD-991 리뷰). null 이면 false. 예전 build(true) 가
   * 거절하던 것을 같게 거절한다.
   */
  private static boolean hasUnencoded(String s, boolean query) {
    if (s == null) return false;
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c >= 0x80 || (query && (c == '[' || c == ']'))) return true;
    }
    return false;
  }

  /**
   * 붙일 쿼리 앞에 둘 구분자(WD-991 리뷰). 기준 URL 에 쿼리({@code ?})가 없으면 언제나 {@code ?} — 경로가 {@code &} 로
   * 끝나도({@code https://a.com/x&}) 그 {@code &} 는 경로의 글자라 쿼리로 이으면 인증 키가 경로에 붙는다(Python {@code
   * _build_request_url} 도 {@code /x&?…}). 쿼리가 있으면 {@code &}, 쿼리가 {@code ?}·{@code &} 로 끝나면 겹쳐 쓰지
   * 않는다. 붙일 것이 없으면 빈 문자열.
   */
  private static String querySeparator(String base, boolean hasPairs) {
    if (!hasPairs) return "";
    if (base.indexOf('?') < 0) return "?";
    return base.endsWith("?") || base.endsWith("&") ? "" : "&";
  }

  /** 프래그먼트({@code #} 부터 끝)를 뗀다 — 서버로 가지 않고, 붙이는 쿼리가 그 뒤로 밀리면 안 되기 때문이다(WD-991). */
  private static String stripFragment(String url) {
    int hash = url.indexOf('#');
    return hash < 0 ? url : url.substring(0, hash);
  }

  /**
   * 쿼리 파라미터 이름·값 하나를 공용 규칙({@link QueryApiKeyEncoding#encode})으로 인코딩한다. null 값은 빈 값으로 본다 — Spring 은
   * null 값을 {@code name}(= 없음)으로, Python 실행기는 {@code name=} 으로 보내 바이트가 달라지므로 빈 값 하나로 맞춘다(WD-200).
   */
  private static String encodeParam(String raw) {
    return QueryApiKeyEncoding.encode(raw != null ? raw : "");
  }

  /**
   * 자유 문장(오류 메시지 등)에서 비밀값을 원문·URL 인코딩형·URL 디코딩형 모두 {@link #maskSecret} 으로 바꾼다. 예외 메시지에 URL 이나 값이 실려
   * 오는 경우를 막는 마지막 방어선이다. 값이 너무 짧으면(4자 미만) 평범한 글자까지 지워지므로 건드리지 않는다.
   */
  public static String scrubSecret(String text, String secret) {
    Scrubber scrubber = Scrubber.of(secret);
    return text == null || scrubber == null ? text : scrubber.scrub(text);
  }

  /**
   * 비밀번호·Basic 덩어리 자리에 넣는 고정 가림 문자열(WD-681) — API 키와 달리 끝 4자도 보이지 않는다. SMTP 실패 문구·baseUrl 사용자
   * 정보({@link BaseUrlUserInfo#mask})·응답의 비밀번호 필드가 모두 이 값 하나를 쓴다.
   */
  public static final String PASSWORD_MASK = "****";

  /**
   * 가린 뒤에도 비밀번호가 글자 그대로 남은 문장(지우기엔 짧은 비밀번호) 대신 쓰는 문구(WD-681). SMTP 실패 문구({@code
   * SmtpFailureMessages.detail})는 같은 규칙({@link #scrubPassword})에서 이 문구 대신 예외 클래스 이름을 쓴다 — 비밀번호는 어떤
   * 경우에도 문구에 나가지 않는다.
   */
  public static final String PASSWORD_WITHHELD = "(비밀번호와 같은 글자가 들어 있어 내용을 가렸습니다)";

  /**
   * 자유 문장(오류 문구·헤더 값)에서 비밀번호를 지우는 규칙 한 곳(SMTP WD-676 · BASIC WD-681). 원문·URL 인코딩형({@link
   * #scrubSecret})과 Base64 형(AUTH LOGIN 형태)을 고정 {@link #PASSWORD_MASK} 로 바꾸고, 지운 뒤에도 비밀번호가 글자 그대로
   * 남으면 (지우기엔 짧은 값) 문장 전체를 {@code withheld} 로 바꾼다.
   *
   * @param text 가릴 문장(null 이면 null)
   * @param password 비밀번호(null·빈 값이면 받은 그대로)
   * @param withheld 비밀번호가 남았을 때 대신 쓸 문구
   */
  public static String scrubPassword(String text, String password, String withheld) {
    return PasswordScrub.of(password).apply(text, withheld);
  }

  /**
   * {@link #scrubPassword} 규칙을 형태(원문·인코딩형·Base64)를 한 번만 계산해 둔 함수로 돌려준다 — 같은 비밀번호로 여러 문장을 가리는
   * 호출부(SMTP 마스커 {@code SmtpFailureMessages.CredentialMasker}, WD-686)가 문장마다 형태를 다시 만들지 않게
   * 한다(WD-681 규칙과 WD-686 의 한 번 계산을 함께 지키려고 둔다). 비밀번호가 남으면 {@code withheld} 를 돌려준다 — null 을 넘기면 호출부가
   * 문장을 버릴 수 있다.
   *
   * @param password 비밀번호(null·빈 값이면 받은 그대로 돌려주는 함수)
   * @param withheld 비밀번호가 남았을 때 대신 돌려줄 값(null 가능)
   */
  public static java.util.function.UnaryOperator<String> passwordScrubberFor(
      String password, String withheld) {
    PasswordScrub scrub = PasswordScrub.of(password);
    return text -> scrub.apply(text, withheld);
  }

  /**
   * 비밀번호 하나를 지우는 데 필요한 값을 한 번만 계산해 둔 것 — {@link SentSecrets} 가 문장마다 형태를 다시 만들지 않도록 만들 때 한 번 계산한다.
   *
   * @param password 비밀번호. null 이면 지울 것 없음
   * @param scrubber 원문·인코딩형 지우개(4자 미만이면 null)
   * @param base64 Base64 형(AUTH LOGIN 형태)
   */
  private record PasswordScrub(String password, Scrubber scrubber, String base64) {

    /** 지울 것이 없는 값. */
    private static final PasswordScrub NONE = new PasswordScrub(null, null, null);

    static PasswordScrub of(String password) {
      if (password == null || password.isEmpty()) return NONE;
      return new PasswordScrub(
          password,
          Scrubber.of(password, PASSWORD_MASK),
          Base64.getEncoder().encodeToString(password.getBytes(StandardCharsets.UTF_8)));
    }

    /** {@link AuthQueryMasker#scrubPassword} 규칙을 적용한다. */
    String apply(String text, String withheld) {
      if (text == null || password == null) return text;
      String out = scrubber != null ? scrubber.scrub(text) : text;
      out = out.replace(base64, PASSWORD_MASK);
      return out.contains(password) ? withheld : out;
    }
  }

  /**
   * 이번 요청에 실은 비밀과 그 가림 규칙(WD-681). 연결 테스트·API_CALL 미리보기·Java 실행기가 응답 본문·헤더·오류 문구를 가릴 때 이것 하나만 쓴다 —
   * Python 실행기({@code api_call_errors.SentSecrets})도 같은 규칙이고 공용 사례 표({@code basicScrub})로 맞춘다.
   *
   * <ul>
   *   <li><b>API 키·Bearer 토큰({@code key})</b>: 예전 그대로 {@code ****}+끝 4자로 가리고, 4자 미만이면 손대지 않는다.
   *   <li><b>Basic 덩어리({@code basicToken}, base64(아이디:비밀번호))</b>: 언제나 고정 {@code ****} 로 가린다 —
   *       「Authorization: Basic …」 을 되울리면 풀어서 비밀번호를 알 수 있고, 끝 4자는 비밀번호 끝 3바이트를 드러낸다. 덩어리는 늘 4자
   *       이상이다.
   *   <li><b>Basic 비밀번호({@code password})</b>: SMTP 비밀번호(WD-676)와 같은 규칙({@link #scrubPassword}) —
   *       자유 문장(오류 문구·헤더·응답 원문)에서 원문·인코딩형을 고정 {@code ****} 로 지우고, 지운 뒤에도 남으면(4자 미만) 그 문장을 {@link
   *       #PASSWORD_WITHHELD} 로 바꾼다. 결과 행을 만드는 본문({@link #maskBody})에서는 지우지 않는다 — 「admin」 같은 짧은 낱말
   *       비밀번호가 응답의 같은 글자를 모두 바꿔 결과 행이 망가졌다. 대신 결과 행에서는 값 전체가 비밀번호와 같은 칸만 가린다({@link #maskRows}).
   * </ul>
   *
   * <p>지우개(형태 목록·가림 문자열)는 만들 때 한 번만 계산한다 — 응답 헤더마다·문장마다 다시 만들지 않는다. 같음 비교는 비밀 값(세 비밀 + 추가 비밀 목록)으로만
   * 한다.
   *
   * <p><b>추가 비밀({@code extraSecrets}, WD-753)</b>: 연결의 추가 인증 헤더 값들. API 키와 같은 규칙({@code ****}+끝 4자,
   * 4자 미만이면 손대지 않음)으로 자유 문장·본문·화면 원문에서 key 다음에 차례로 가린다 — 대상이 받은 헤더를 응답에 되울려도(httpbin /headers 등) 값이
   * 그대로 보이지 않게.
   */
  public static final class SentSecrets {

    /** 가릴 비밀이 없는 설정(인증 없음). */
    public static final SentSecrets NONE = new SentSecrets(null, null, null);

    private final String key;
    private final String basicToken;
    private final String password;
    private final Scrubber keyScrubber;
    private final Scrubber tokenScrubber;
    private final Scrubber passwordBodyScrubber;
    private final PasswordScrub passwordScrub;
    private final List<String> extraSecrets;
    private final List<BaseUrlQuerySecrets.EchoedSecret> echoedSecrets;
    private final List<Scrubber> extraScrubbers;

    /**
     * 추가 비밀 없이 만든다 — WD-753 전 호출처(연결 테스트·공용 사례 표 등)가 그대로 쓴다.
     *
     * @param key API 키·Bearer 토큰(없으면 null)
     * @param basicToken Basic 덩어리(BASIC 이 아니면 null)
     * @param password Basic 비밀번호(BASIC 이 아니면 null)
     */
    public SentSecrets(String key, String basicToken, String password) {
      this(key, basicToken, password, List.of());
    }

    /**
     * @param key API 키·Bearer 토큰(없으면 null)
     * @param basicToken Basic 덩어리(BASIC 이 아니면 null)
     * @param password Basic 비밀번호(BASIC 이 아니면 null)
     * @param extraSecrets 추가 인증 헤더 값들(WD-753, 보낸 순서). null 이면 없음. 원소 null·4자 미만은 지우개 없이 둔다
     */
    public SentSecrets(String key, String basicToken, String password, List<String> extraSecrets) {
      this(key, basicToken, password, extraSecrets, List.of());
    }

    /** 되울린 URL 쿼리 비밀까지 받는 본 생성자 — {@link #withEchoedSecrets} 로만 채운다(WD-1999). */
    private SentSecrets(
        String key,
        String basicToken,
        String password,
        List<String> extraSecrets,
        List<BaseUrlQuerySecrets.EchoedSecret> echoedSecrets) {
      this.key = key;
      this.basicToken = basicToken;
      this.password = password;
      this.keyScrubber = Scrubber.of(key);
      this.tokenScrubber = Scrubber.of(basicToken, PASSWORD_MASK);
      this.passwordBodyScrubber = Scrubber.of(password, PASSWORD_MASK);
      this.passwordScrub = PasswordScrub.of(password);
      // List.copyOf 는 null 원소를 받지 않는다 — 값이 빈 추가 헤더도 그대로 두고 지우개만 건너뛴다.
      this.extraSecrets =
          extraSecrets == null
              ? List.of()
              : java.util.Collections.unmodifiableList(new ArrayList<>(extraSecrets));
      List<Scrubber> scrubbers = new ArrayList<>();
      for (String secret : this.extraSecrets) {
        Scrubber scrubber = Scrubber.of(secret);
        if (scrubber != null) scrubbers.add(scrubber);
      }
      this.echoedSecrets = List.copyOf(echoedSecrets);
      for (BaseUrlQuerySecrets.EchoedSecret echoed : this.echoedSecrets) {
        Scrubber scrubber = Scrubber.of(echoed.text(), echoed.mask());
        if (scrubber != null) scrubbers.add(scrubber);
      }
      this.extraScrubbers = List.copyOf(scrubbers);
    }

    /**
     * 되울린 URL 쿼리 비밀까지 가리는 새 규칙(WD-1999) — 미리보기·연결 테스트가 <b>화면에 보일 것</b>에만 쓴다. 실행기가 쓰는 규칙은 바꾸지 않는다(가린
     * 글이 적재 행이 될 수 있다). 더할 것이 없으면 자신을 돌려준다.
     */
    public SentSecrets withEchoedSecrets(List<BaseUrlQuerySecrets.EchoedSecret> echoed) {
      return echoed.isEmpty()
          ? this
          : new SentSecrets(key, basicToken, password, extraSecrets, echoed);
    }

    public String key() {
      return key;
    }

    /** 추가 인증 헤더 값들(WD-753, 수정할 수 없는 목록). */
    public List<String> extraSecrets() {
      return extraSecrets;
    }

    public String basicToken() {
      return basicToken;
    }

    public String password() {
      return password;
    }

    /**
     * 오류 문구·헤더 값 같은 자유 문장을 가린다.
     *
     * <p>먼저 문장 안 URL 의 사용자 정보 비밀번호를 {@code 아이디:****@} 로 가린다(WD-699, {@link
     * BaseUrlUserInfo#maskInText}) — 옛 연결(API_KEY·BEARER + baseUrl 사용자 정보)은 그 비밀번호가 이 비밀 목록에 없어,
     * 분류하지 못한 원문·되울린 헤더로 새었다. 이 가림을 여기 한 곳에 두어 실행·미리보기·연결 테스트가 모두 같이 받는다. Python {@code
     * SentSecrets.scrub} 과 같은 순서다.
     */
    public String scrubText(String text) {
      if (text == null) return null;
      String out = BaseUrlUserInfo.maskInText(text);
      out = keyScrubber != null ? keyScrubber.scrub(out) : out;
      // 추가 인증 헤더 값(WD-753)은 key 와 같은 규칙으로 key 다음에 차례로 지운다.
      for (Scrubber extra : extraScrubbers) out = extra.scrub(out);
      out = tokenScrubber != null ? tokenScrubber.scrub(out) : out;
      return passwordScrub.apply(out, PASSWORD_WITHHELD);
    }

    /**
     * 결과 행을 만드는 응답 본문을 가린다 — API 키·토큰·Basic 덩어리만({@link AuthQueryMasker#maskBody} 규칙, JSON 이스케이프
     * 포함). Basic 비밀번호 원문은 건드리지 않는다(구조 데이터 보존, 위 설명).
     */
    public String maskBody(String body) {
      String out = maskBodyWith(keyScrubber, body);
      // 추가 인증 헤더 값(WD-753)도 JSON 이스케이프까지 key 와 같은 본문 규칙으로 가린다.
      for (Scrubber extra : extraScrubbers) out = maskBodyWith(extra, out);
      return maskBodyWith(tokenScrubber, out);
    }

    /** 화면에 그대로 보이는 응답 원문(rawJson·연결 테스트 본문)을 가린다 — {@link #maskBody} 에 비밀번호 규칙을 더한다. */
    public String maskRawText(String body) {
      return maskPasswordInMaskedBody(maskBody(body));
    }

    /**
     * 이미 {@link #maskBody} 를 거친 본문에 비밀번호 규칙만 더한다 — 결과 행용 본문과 화면 원문을 함께 만드는 곳(API_CALL 미리보기)이 본문을 두
     * 번 가리지 않게 쓴다. 지운 뒤에도 비밀번호가 남으면(지우기엔 짧은 값) 본문 전체를 {@link #PASSWORD_WITHHELD} 로 바꾼다.
     */
    public String maskPasswordInMaskedBody(String maskedBody) {
      if (maskedBody == null || password == null || password.isEmpty()) return maskedBody;
      String out = maskBodyWith(passwordBodyScrubber, maskedBody);
      return out.contains(password) ? PASSWORD_WITHHELD : out;
    }

    /**
     * 결과 행에서 값 전체가 Basic 비밀번호와 같은 칸만 {@code ****} 로 바꾼다 — 다른 칸·부분 일치는 그대로다. 바꿀 칸이 든 행만 복사하고, 바꿀 것이
     * 없으면 받은 목록을 그대로 돌려준다.
     */
    public List<Map<String, Object>> maskRows(List<Map<String, Object>> rows) {
      if (rows == null || password == null || password.isEmpty()) return rows;
      List<Map<String, Object>> out = null;
      for (int i = 0; i < rows.size(); i++) {
        Map<String, Object> row = rows.get(i);
        if (row.values().stream().noneMatch(v -> v instanceof String str && isPassword(str)))
          continue;
        if (out == null) out = new ArrayList<>(rows);
        Map<String, Object> copy = new LinkedHashMap<>(row);
        copy.replaceAll((k, v) -> v instanceof String str && isPassword(str) ? PASSWORD_MASK : v);
        out.set(i, copy);
      }
      return out != null ? out : rows;
    }

    /**
     * 스칼라 값 하나가 Basic 비밀번호와 전체 일치하면 {@code ****} 로 바꾼다 — {@link #maskRows} 와 같은 전체 일치 규칙이다. 값은
     * 문자열·숫자·불리언만 보고(숫자로 온 비밀번호 123456 도 가린다) 그 밖의 값은 그대로 둔다. 키는 여기가 아니라
     * ApiCallPreviewService.usableRawKey 로 거른다. 원본 모드 미리보기가 스칼라 칸에 쓴다.
     */
    public Object maskScalar(Object value) {
      if (!(value instanceof String || value instanceof Number || value instanceof Boolean)) {
        return value;
      }
      return isPassword(String.valueOf(value)) ? PASSWORD_MASK : value;
    }

    /** 문자열이 Basic 비밀번호와 전체 일치하는지 — 비밀번호가 없거나 null 이면 false. maskRows·maskScalar 가 함께 쓴다. */
    private boolean isPassword(String s) {
      return s != null && password != null && !password.isEmpty() && password.equals(s);
    }

    @Override
    public boolean equals(Object o) {
      return o instanceof SentSecrets other
          && Objects.equals(key, other.key)
          && Objects.equals(basicToken, other.basicToken)
          && Objects.equals(password, other.password)
          && extraSecrets.equals(other.extraSecrets)
          && echoedSecrets.equals(other.echoedSecrets);
    }

    @Override
    public int hashCode() {
      return Objects.hash(key, basicToken, password, extraSecrets, echoedSecrets);
    }

    /** 비밀 값을 담지 않는다 — 로그·디버거에 원문이 찍히지 않게. 추가 비밀(WD-753)은 개수만 싣는다. */
    @Override
    public String toString() {
      return "SentSecrets[key="
          + (key != null)
          + ", basic="
          + (basicToken != null)
          + ", extra="
          + extraSecrets.size()
          + "]";
    }
  }

  /** {@link #scrubSecret(String, String)} 와 같되 가림 문자열을 정한다 — 끝 4자도 보이면 안 되는 비밀번호용(SMTP, WD-676). */
  public static String scrubSecret(String text, String secret, String mask) {
    return text == null ? null : scrubberFor(secret, mask).apply(text);
  }

  /**
   * {@link #scrubSecret(String, String, String)} 의 가릴 형태(원문·URL 인코딩형·디코딩형)를 한 번만 계산해 둔 함수(WD-686) —
   * 같은 비밀로 여러 문장을 가리는 호출부(SMTP 실패 사슬의 예외마다)가 형태를 매번 다시 만들지 않게 한다. 비밀이 없거나 너무 짧으면 그대로 돌려주는 함수다. 지우개는
   * 가림 문자열을 정한 {@link Scrubber#of(String, String)}(WD-681)로 만든다.
   */
  public static java.util.function.UnaryOperator<String> scrubberFor(String secret, String mask) {
    Scrubber scrubber = Scrubber.of(secret, mask);
    if (scrubber == null) return text -> text;
    return scrubber::scrub;
  }

  /**
   * 응답 본문에서 보낸 비밀을 가린다(WD-657) — API_CALL 미리보기(결과 행·rawJson 이 함께 쓰는 본문)와 연결 테스트의 응답 본문이 같은 규칙을 쓴다.
   *
   * <p>본문 문자열에서 비밀을 바로 바꾸면 새는 경우가 남는다 — JSON 이스케이프된 형태(슬래시 앞 역슬래시·유니코드 이스케이프)는 문자열 비교로 못 찾지만 파싱하면
   * 원문이 되고, 따옴표 없는 숫자 비밀을 바꾸면 JSON 이 깨진다. 그래서 JSON 이면 파싱한 값마다 가려 다시 쓴다.
   *
   * <ul>
   *   <li>비밀이 없거나 최소 길이(4자) 미만이면 손대지 않는다 — 짧은 값을 지우면 평범한 글자까지 지워진다.
   *   <li>어느 형태의 비밀도 없고 역슬래시(JSON 이스케이프)도 없으면 파싱하지 않고 그대로 돌려준다 — 대부분의 응답이 여기서 끝난다.
   *   <li>문자열에 걸린 것은 없고 역슬래시만 있으면 스트리밍 판정({@link #jsonValuesContainSecret})으로 이스케이프된 비밀이 실제로 있을 때만
   *       트리를 만든다(WD-676) — 없으면 원문을 그대로 돌려준다.
   *   <li>가린 값이 하나도 없으면 원문 형태(줄바꿈·들여쓰기)를 지키려고 문자열 가림만 한 본문을 돌려준다.
   *   <li>JSON 이 아니면(파싱 실패) 문자열 가림 결과.
   * </ul>
   *
   * @param body 응답 본문(null 가능)
   * @param secret 보낸 비밀. null 이면 가릴 것 없음
   */
  public static String maskBody(String body, String secret) {
    return maskBodyWith(Scrubber.of(secret), body);
  }

  /** 본문 가림 본체 — 가림 문자열이 정해진 {@code scrubber} 로 문자열·JSON 값을 가린다. */
  private static String maskBodyWith(Scrubber scrubber, String body) {
    if (body == null || scrubber == null) return body;
    String textMasked = scrubber.scrub(body);
    if (textMasked.equals(body)) {
      if (body.indexOf('\\') < 0) return body;
      // 문자열 가림에 걸린 것이 없고 역슬래시만 있으면(WD-676) 트리를 만들기 전에 스트리밍으로 비밀이 실제로 있는지 본다 — 역슬래시는
      // 흔해(「\/」·「\n」·유니코드 이스케이프) 큰 응답마다 전체 트리를 만들던 비용을 비밀이 있을 때만 치른다.
      if (!jsonValuesContainSecret(body, scrubber)) return body;
    }
    return maskJsonTree(body, scrubber, textMasked);
  }

  /**
   * 본문을 JSON 트리로 읽어 값마다 가린다. 가린 것이 없거나 JSON 이 아니면 {@code fallback}(문자열 가림 결과)을 돌려준다.
   *
   * @param fallback 가린 것이 없을 때 돌려줄 본문 — 원문 형태(줄바꿈·들여쓰기)를 지킨다
   */
  private static String maskJsonTree(String body, Scrubber scrubber, String fallback) {
    ObjectMapper mapper = ExactJsonMapper.INSTANCE;
    try {
      JsonNode tree = mapper.readTree(body);
      if (tree == null) return fallback;
      JsonNode masked = maskNode(tree, scrubber);
      // 바뀐 노드만 새로 만들므로 같은 객체면 가린 것이 없다.
      return masked == tree ? fallback : mapper.writeValueAsString(masked);
    } catch (JacksonException e) {
      return fallback;
    }
  }

  /** 테스트 교차 검증용 — 스트리밍 판정을 건너뛰고 늘 트리 경로로 가린다(WD-676, {@link #jsonValuesContainSecret} 의 기준). */
  static String maskBodyViaTree(String body, String secret) {
    Scrubber scrubber = Scrubber.of(secret);
    if (body == null || scrubber == null) return body;
    return maskJsonTree(body, scrubber, scrubber.scrub(body));
  }

  /**
   * JSON 본문의 키·값 가운데 {@link #maskNode} 가 가릴 것이 하나라도 있는지 스트리밍으로 본다(WD-676) — 트리를 만들지 않는다.
   *
   * <p>판정 규칙은 {@link #maskNode} 와 같은 근거를 쓴다 — 어긋나면 이스케이프된 비밀이 새므로 두 경로를 같은 입력 표로 교차 검증한다.
   *
   * <ul>
   *   <li>키·문자열: 이스케이프를 푼 텍스트에 {@link Scrubber#scrub} 을 적용해 바뀌면 있음.
   *   <li>정수: {@code getBigIntegerValue().toString()} 이 비밀 형태와 같으면 있음 — 트리 정수 노드의 {@code
   *       asString()} 와 같은 표기.
   *   <li>소수: {@code getDecimalValue().toString()} 이 비밀 형태와 같으면 있음 — {@link ExactJsonMapper} 의 정확한
   *       BigDecimal 노드 {@code asString()} 와 같은 정규형(예: {@code 1e3} → {@code 1E+3}).
   * </ul>
   *
   * JSON 이 아니면(파싱 오류) 없음으로 본다 — 트리 경로도 파싱 실패면 문자열 가림 결과를 돌려주므로 결과가 같다.
   */
  static boolean jsonValuesContainSecret(String body, Scrubber scrubber) {
    try (JsonParser parser = ExactJsonMapper.INSTANCE.createParser(body)) {
      JsonToken token;
      while ((token = parser.nextToken()) != null) {
        switch (token) {
          case PROPERTY_NAME, VALUE_STRING -> {
            String text = parser.getString();
            if (!scrubber.scrub(text).equals(text)) return true;
          }
          case VALUE_NUMBER_INT -> {
            if (scrubber.forms().contains(parser.getBigIntegerValue().toString())) return true;
          }
          case VALUE_NUMBER_FLOAT -> {
            if (scrubber.forms().contains(parser.getDecimalValue().toString())) return true;
          }
          default -> {
            // 구조 토큰·불리언·null 은 가릴 것이 없다.
          }
        }
      }
      return false;
    } catch (JacksonException e) {
      // Jackson 3(WD-793): 파싱 오류는 비검사 JacksonException 이다(예전 IOException 자리).
      return false;
    }
  }

  /**
   * JSON 값 하나를 재귀로 가린다. 바뀐 것이 없으면 받은 노드를 그대로 돌려주고, 바뀐 노드(와 그 조상)만 새로 만든다.
   *
   * <ul>
   *   <li>문자열·키: 든 비밀을 가린 문자열로 바꾼다.
   *   <li>숫자: 숫자 그대로 둔다 — 값 전체가 비밀의 한 형태와 똑같을 때만 가린 문자열로 바꾼다. 비밀을 일부로 품은 숫자까지 바꾸면 미리보기 행의 타입·값이 실제
   *       실행과 달라진다.
   *   <li>키를 가린 결과가 같은 객체의 다른 키와 겹치면 둘 다 남긴다 — 뒤의 것에 「 (2)」 같은 꼬리를 붙인다(덮어쓰면 값이 사라진다).
   * </ul>
   */
  private static JsonNode maskNode(JsonNode node, Scrubber scrubber) {
    if (node.isObject()) {
      List<Map.Entry<String, JsonNode>> entries = new ArrayList<>();
      boolean changed = false;
      // fields() 는 Jackson 3(Boot 4)에서 사라지므로 같은 순서를 주는 properties() 로 순회한다.
      for (Map.Entry<String, JsonNode> e : node.properties()) {
        String key = scrubber.scrub(e.getKey());
        JsonNode value = maskNode(e.getValue(), scrubber);
        if (!key.equals(e.getKey()) || value != e.getValue()) changed = true;
        entries.add(Map.entry(key, value));
      }
      if (!changed) return node;
      ObjectNode out = ExactJsonMapper.INSTANCE.createObjectNode();
      for (Map.Entry<String, JsonNode> e : entries) {
        out.set(uniqueKey(out, e.getKey()), e.getValue());
      }
      return out;
    }
    if (node.isArray()) {
      List<JsonNode> items = new ArrayList<>();
      boolean changed = false;
      for (JsonNode child : node) {
        JsonNode masked = maskNode(child, scrubber);
        if (masked != child) changed = true;
        items.add(masked);
      }
      if (!changed) return node;
      ArrayNode out = ExactJsonMapper.INSTANCE.createArrayNode();
      items.forEach(out::add);
      return out;
    }
    if (node.isString()) {
      String text = node.asString();
      String scrubbed = scrubber.scrub(text);
      return scrubbed.equals(text) ? node : StringNode.valueOf(scrubbed);
    }
    if (node.isNumber() && scrubber.forms().contains(node.asString())) {
      return StringNode.valueOf(scrubber.mask());
    }
    return node;
  }

  /** 객체에 이미 있는 키면 「 (2)」「 (3)」… 꼬리를 붙여 겹치지 않는 키를 만든다. */
  private static String uniqueKey(ObjectNode out, String key) {
    if (!out.has(key)) return key;
    int n = 2;
    while (out.has(key + " (" + n + ")")) n++;
    return key + " (" + n + ")";
  }

  /**
   * 비밀 하나를 가리는 데 필요한 값을 한 번만 계산해 둔 것(WD-657) — 본문의 값마다 형태·가림 문자열을 다시 만들지 않는다. 패키지 공개는 테스트가 스트리밍 판정에
   * 직접 넘기기 위해서다(WD-676).
   *
   * @param forms 지울 형태(긴 것부터, 최소 길이 이상만)
   * @param mask 바꿔 넣을 가림 문자열({@link #maskSecret} 또는 {@link #PASSWORD_MASK})
   */
  record Scrubber(List<String> forms, String mask) {

    /** API 키 규칙({@link #maskSecret}, 끝 4자 보임) 지우개. 비밀이 없거나 최소 길이 미만이면 null — 가릴 것이 없다. */
    static Scrubber of(String secret) {
      return of(secret, maskSecret(secret));
    }

    /** 가림 문자열을 정한 지우개 — 비밀번호·Basic 덩어리용 고정 가림(WD-681). 비밀이 없거나 최소 길이 미만이면 null. */
    static Scrubber of(String secret, String mask) {
      if (secret == null || secret.length() < MIN_SCRUB_LENGTH) return null;
      List<String> forms =
          secretForms(secret).stream().filter(f -> f.length() >= MIN_SCRUB_LENGTH).toList();
      return new Scrubber(forms, mask);
    }

    String scrub(String text) {
      String out = text;
      for (String form : forms) {
        out = out.replace(form, mask);
      }
      return out;
    }
  }

  /**
   * 비밀값이 문장에 나타날 수 있는 형태들(실제로 보낸 형태, 원문, form 인코딩, %20 인코딩, 이미 인코딩된 값의 디코딩형). 긴 것부터 지운다.
   *
   * <p>실제로 보낸 형태({@link QueryApiKeyEncoding#encode})는 섞인 키({@code abc%2Bd==} → {@code
   * abc%2Bd%3D%3D})나 {@code * ~} 가 든 키에서 다른 형태와 다르다 — 리다이렉트 Location·응답 본문이 보낸 쿼리를 되울리면 이 형태로 실려
   * 온다(WD-182).
   */
  private static Set<String> secretForms(String secret) {
    Set<String> forms = new LinkedHashSet<>();
    forms.add(QueryApiKeyEncoding.encode(secret));
    String formEncoded = URLEncoder.encode(secret, StandardCharsets.UTF_8);
    forms.add(formEncoded);
    forms.add(formEncoded.replace("+", "%20"));
    forms.add(secret);
    try {
      forms.add(URLDecoder.decode(secret, StandardCharsets.UTF_8));
    } catch (IllegalArgumentException ignored) {
      // 잘못된 % 시퀀스 — 디코딩형은 없다고 본다.
    }
    return forms.stream()
        .sorted((a, b) -> Integer.compare(b.length(), a.length()))
        .collect(java.util.stream.Collectors.toCollection(LinkedHashSet::new));
  }

  /**
   * 호출용 URI 와 표시용 URL 묶음.
   *
   * @param callUrl 실제 HTTP 호출에 쓰는 URL(키 원문 포함 — 응답·로그·DB 로 내보내지 말 것)
   * @param displayUrl 응답·화면·로그에 내보낼 URL(인증 파라미터 값이 {@code ****XXXX}, 사용자 정보 비밀번호와 기준 URL 의 쿼리 비밀은
   *     {@code ****})
   */
  public record AuthQueryUrls(String callUrl, String displayUrl) {

    /**
     * 호출용 URI. 이미 인코딩된 문자열을 다시 인코딩하지 않고 그대로 해석한다(WD-991). 해석할 수 없으면(쿼리 인증이 아니라 {@link #build} 의 검사를
     * 거치지 않은 URL 등) 원문을 담은 {@code IllegalArgumentException} 대신 고정 문구의 {@link
     * InvalidRequestUrlException} 을 던진다(WD-991 리뷰 — cause 도 잇지 않는다).
     */
    public URI callUri() {
      return parseCallUri(callUrl);
    }
  }

  /**
   * 주소(경로·주소에 직접 쓴 쿼리)에 URL 에 그대로 쓸 수 없는 문자가 있어 호출 URL 을 만들 수 없을 때. 메시지에 값 원문을 담지 않는다. 인증
   * 키(WD-182)와 쿼리 파라미터 이름·값(WD-200)은 공용 규칙으로 인코딩되므로 그 때문에는 나지 않는다 — 「쿼리 파라미터 값은 URL 인코딩해 넣으세요」 안내를
   * 걷어 냈다.
   */
  public static final class InvalidRequestUrlException extends IllegalArgumentException {

    public InvalidRequestUrlException() {
      super(
          "요청 URL 을 만들 수 없습니다 — 주소에 제어 문자, 잘못된 %·주소(호스트) 표기,"
              + " 인코딩되지 않은 한글 등 URL 에 쓸 수 없는 문자가 있습니다."
              + " 주소에 직접 쓴 경로·쿼리 값은 URL 인코딩해 넣으세요"
              + "(쿼리 파라미터 칸·API 키는 인코딩한 값·인코딩하지 않은 값 모두 넣을 수 있습니다)");
    }
  }
}
