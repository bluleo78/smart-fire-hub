package com.smartfirehub.pipeline.service.executor;

import com.smartfirehub.pipeline.service.ValueConversion;
import java.math.BigDecimal;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;
import org.springframework.core.io.buffer.DataBufferLimitException;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;

/**
 * API 호출(API_CALL 스텝 실행·「테스트 호출」 미리보기) 실패를 분류해 사용자에게 보일 한국어 문구를 만든다(WD-150).
 *
 * <p><b>왜 필요한가.</b> 예전에는 {@code Authentication failed (401): <URL>}·{@code Could not resolve
 * hostname} 같은 영어 원문이 실행 상세에 그대로 저장됐고, 타임아웃·연결 거부는 원인이 cause 에만 남아 {@code API call failed after N
 * retries} 만 보였다. 미리보기는 같은 연결 거부를 {@code Connection refused: …} 로 보여 줘 두 화면이 달랐다. 실행과 미리보기가 이 클래스
 * 하나로 분류·문구를 만들어 같은 상황엔 같은 문장이 나오게 한다.
 *
 * <p><b>비밀값.</b> API_KEY 를 쿼리 문자열로 보내는 인증 방식이 있어, 요청 URL 을 문구에 넣으면 키가 실행 기록(DB)·로그에 남는다. 문구에 넣는 URL
 * 은 항상 {@link #redactUrl} 로 「스킴://호스트[:포트]/경로」까지만 남긴다.
 *
 * <p><b>운영 기본 경로는 Python 실행기다.</b> {@code firehub-executor/app/services/api_call_errors.py} 가 같은
 * 문장을 그대로 쓴다 — 문구를 바꾸면 양쪽을 함께 고칠 것(양쪽 테스트가 같은 문자열을 단언한다).
 */
public final class ApiCallErrorMessages {

  /** 문구 안의 URL 에서 쿼리·프래그먼트를 지우기 위한 패턴 — 분류하지 못한 원문을 그대로 쓸 때의 마지막 방어선. */
  private static final Pattern URL_QUERY_IN_TEXT =
      Pattern.compile("(?i)(https?://[^\\s?#\"'<>]*)[?#][^\\s\"'<>]*");

  /**
   * 문구 안 URL 의 userinfo(user:pass@)를 지우는 패턴 — 「a:x@b:y@host」 처럼 @ 가 여럿이어도 마지막 @ 까지 지운다(WD-676,
   * Python 과 같다).
   */
  private static final Pattern URL_USERINFO_IN_TEXT =
      Pattern.compile("(?i)(https?://)(?:[^\\s/@\"'<>]+@)+");

  private ApiCallErrorMessages() {}

  // ---------------------------------------------------------------------------
  // HTTP 상태
  // ---------------------------------------------------------------------------

  /**
   * 이 HTTP 상태를 재시도할지. 5xx 와 408(Request Timeout)·429(Too Many Requests)만 재시도한다 — 그 밖의
   * 4xx(400·401·403·404·405 등)는 다시 보내도 같은 답이 오므로 즉시 실패시켜 실패까지 오래 걸리지 않게 한다.
   */
  public static boolean isRetryableStatus(int status) {
    return status >= 500 || status == 408 || status == 429;
  }

  /** HTTP 오류 상태별 짧은 안내. 응답 본문은 담지 않는다(크기·민감 정보 문제로 실행 기록에 남기지 않는다). */
  public static String httpStatus(int status) {
    return switch (status) {
      case 400 -> "요청이 거부되었습니다(HTTP 400) — 요청 파라미터·본문 형식을 확인하세요";
      case 401 -> "인증에 실패했습니다(HTTP 401) — API 키·토큰 설정을 확인하세요";
      case 403 -> "접근이 거부되었습니다(HTTP 403) — API 키 권한이나 허용 IP 설정을 확인하세요";
      case 404 -> "요청한 주소를 찾을 수 없습니다(HTTP 404) — URL 경로를 확인하세요";
      case 405 -> "허용되지 않는 요청 방식입니다(HTTP 405) — GET/POST 설정을 확인하세요";
      case 408 -> "대상 서버가 요청 시간 초과로 응답했습니다(HTTP 408)";
      case 429 -> "요청이 너무 많아 대상 서버가 거부했습니다(HTTP 429) — 호출 빈도를 줄이거나 잠시 후 다시 시도하세요";
      default -> {
        if (status >= 500) {
          yield "대상 서버 오류(HTTP " + status + ")";
        }
        if (status >= 400) {
          yield "요청이 거부되었습니다(HTTP " + status + ")";
        }
        yield "예상하지 못한 응답입니다(HTTP " + status + ")";
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 전송 오류·한도
  // ---------------------------------------------------------------------------

  /** 응답 시간 초과. 초 단위로 보이되 1초 미만·소수(예: 300ms → 0.3초)도 그대로 보이게 한다. */
  public static String timeout(int timeoutMs) {
    return "응답 시간 초과(" + seconds(timeoutMs) + "초) — 대상 서버 상태나 시간 제한을 확인하세요";
  }

  public static String connectionRefused() {
    return "연결이 거부되었습니다 — 주소·포트와 서버 실행 여부를 확인하세요";
  }

  /** 거부가 아닌 연결 실패(연결 끊김·경로 없음 등). */
  public static String connectionFailed() {
    return "대상 서버에 연결하지 못했습니다 — 주소·포트와 네트워크 상태를 확인하세요";
  }

  /**
   * HTTP 클라이언트(Reactor Netty)가 받지 않는 호스트 이름(밑줄 등)일 때(WD-676) — {@link
   * UrlAuthority#requireClientSupportedHost}.
   */
  public static String unsupportedHostName(String host) {
    return "이 호스트 이름은 호출할 수 없습니다(밑줄 등 지원하지 않는 문자): " + host;
  }

  public static String unknownHost(String host) {
    return "호스트 이름을 찾을 수 없습니다: " + host;
  }

  /**
   * GET 미리보기에 메서드를 바꾸는 헤더·쿼리가 실려 있을 때(WD-970) — 대상 서버가 GET 을 쓰기로 처리할 수 있어 부르기 전에 막는다. 이름만 담고 값·비밀은
   * 담지 않는다.
   */
  public static String methodOverrideInGetPreview(String name, boolean header) {
    return "GET 미리보기에는 메서드를 바꾸는 "
        + (header ? "헤더" : "쿼리")
        + " "
        + name
        + " 을(를) 보낼 수 없습니다 — 대상 서버가 GET 을 다른 메서드(쓰기)로 처리할 수 있습니다. 연결·요청에서 이 이름을 빼거나, 쓰기 확인은 POST 미리보기로 하세요";
  }

  /**
   * 연결 테스트(GET)에 메서드를 바꾸는 헤더·쿼리가 실려 있을 때(WD-998) — 미리보기(WD-970)와 같은 이유로 부르기 전에 막는다. 이름만 담고 값·비밀은 담지
   * 않는다.
   */
  public static String methodOverrideInConnectionTest(String name, boolean header) {
    return "연결 테스트에는 메서드를 바꾸는 "
        + (header ? "헤더" : "쿼리")
        + " "
        + name
        + " 을(를) 보낼 수 없습니다 — 대상 서버가 GET 을 다른 메서드(쓰기)로 처리할 수 있습니다. 기본 URL·헬스체크 경로·인증 설정에서 이 이름을 빼세요";
  }

  /** 연결 테스트가 리다이렉트 Location 의 메서드 변경 쿼리를 만나 따라가지 않을 때(WD-998) — 이름은 대상 서버에서 왔다. 이름만 담는다. */
  public static String methodOverrideInConnectionTestRedirect(String name) {
    return "연결 테스트 중 대상 서버가 메서드를 바꾸는 쿼리 "
        + name
        + " 이(가) 붙은 주소로 리다이렉트해 따라가지 않았습니다 — 대상 서버가 GET 을 다른 메서드(쓰기)로 처리할 수 있습니다. 대상 서버의 리다이렉트 주소를 확인하세요";
  }

  /** 미리보기가 지원하지 않는 HTTP 메서드(WD-969) — 대상을 부르기 전에 낸다. */
  public static String unsupportedPreviewMethod(String method) {
    return "미리보기(테스트 호출)는 GET·POST 만 지원합니다 — 요청한 "
        + method
        + " 요청을 보낼 수 없습니다. HTTP 메서드를 GET 또는 POST 로 바꿔 다시 시도하세요";
  }

  /**
   * HTTP 메서드 값이 표준 메서드가 아닐 때(WD-969 리뷰 후속) — 설정에 저장된 값을 그대로 전송하면 WebClient 가 빈 이름 요청을 만들어 전송 오류로
   * 분류되고, 그 오류는 재시도 대상이라 같은 잘못을 N회 반복한다. 그래서 재시도하지 않는 안내 오류({@link ApiCallException})로 낸다.
   *
   * <p>TRACE 는 데이터 수집에 쓰지 않아 아래 권장 목록에서 빠졌지만 표준 메서드라 계속 허용한다 — 이 문구를 읽고 목록에 맞춰 허용 집합까지 줄이지 말 것(허용
   * 검사는 {@link RedirectFollower#resolveMethod}).
   */
  public static String unsupportedHttpMethod(String method) {
    return "지원하지 않는 HTTP 메서드입니다: "
        + method
        + " — GET·HEAD·POST·PUT·PATCH·DELETE·OPTIONS 중 하나로 설정하세요";
  }

  public static String responseTooLarge(int maxMb) {
    return "응답 크기가 제한(" + maxMb + "MB)을 넘었습니다 — 응답 크기 제한을 늘리거나 페이지 크기를 줄이세요";
  }

  /**
   * 돌 수 없는 응답 크기 한도(maxResponseSizeMb) 문구(WD-810) — 러너(실행 전 검사)와 실행기(방어 검사)가 같은 문장을 실행 기록에 남기도록 한
   * 곳에서 만든다. 범위·기본값은 실행기 상수에서 가져온다.
   */
  public static String maxResponseSizeOutOfRange() {
    return "응답 크기 한도(maxResponseSizeMb)가 잘못되었습니다. "
        + ApiCallExecutor.MIN_MAX_RESPONSE_SIZE_MB
        + "~"
        + ApiCallExecutor.MAX_MAX_RESPONSE_SIZE_MB
        + "MB 로 고치거나 지우면 기본 "
        + ApiCallExecutor.DEFAULT_MAX_RESPONSE_SIZE_MB
        + "MB 를 씁니다 — AI 어시스턴트에게 이 스텝의 응답 크기 한도를 고쳐 달라고 요청하세요.";
  }

  /**
   * 돌 수 없는 OFFSET 페이지 크기(pageSize &lt; 1) 문구(WD-1455) — 실행기가 첫 호출 전에 막을 때 실행 기록에 남긴다. 최솟값·기본값은 실행기
   * 상수에서 가져온다.
   */
  public static String pageSizeOutOfRange() {
    return "페이지 크기(pageSize)가 잘못되었습니다. "
        + ApiCallExecutor.MIN_PAGE_SIZE
        + "~"
        + ApiCallExecutor.MAX_PAGE_SIZE
        + " 사이의 정수로 고치거나 지우면 기본 "
        + ApiCallExecutor.DEFAULT_PAGE_SIZE
        + " 을 씁니다 — AI 어시스턴트에게 이 스텝의 페이지 크기를 고쳐 달라고 요청하세요.";
  }

  /**
   * 미리보기가 저장 상한으로 깎은 한도를 넘었을 때 문구(WD-1572) — 옛 스텝의 실행 한도(101~2047MB)는 실행에서 그대로 쓰이므로 「제한을 늘리라」는 일반
   * 문구 대신 미리보기 상한과 스텝 한도를 함께 밝힌다.
   */
  public static String previewResponseTooLarge(int previewMaxMb, int stepMaxMb) {
    return "응답 크기가 미리보기 제한("
        + previewMaxMb
        + "MB)을 넘었습니다 — 이 스텝의 응답 크기 제한("
        + stepMaxMb
        + "MB)은 실행에서 그대로 쓰이니 실행으로 확인하거나 페이지 크기를 줄이세요";
  }

  /** 한도 값을 모르는 경로(미리보기 등)용. */
  public static String responseTooLarge() {
    return "응답 크기가 너무 큽니다 — 페이지 크기를 줄여 보세요";
  }

  public static String tooManyRedirects(int max) {
    return "리다이렉트가 너무 많습니다(최대 " + max + "회)";
  }

  /**
   * 3xx 응답에 Location 헤더가 없을 때(WD-676) — Python {@code redirect_without_location_message} 와 같은 문장이다.
   */
  public static String redirectWithoutLocation() {
    return "리다이렉트 응답에 이동할 주소(Location)가 없습니다";
  }

  /**
   * Location 이 URL 문법에 맞지 않을 때(WD-676, 공백·한글 등) — 주소는 싣지 않는다(쿼리에 비밀이 있을 수 있다). Python 실행기는 이 경우
   * httpx 가 인코딩해 보내므로 두 실행기 결과가 다르다.
   */
  public static String invalidRedirectLocation() {
    return "리다이렉트 응답의 이동할 주소(Location) 형식이 올바르지 않습니다";
  }

  public static String notJson() {
    return "응답이 JSON 형식이 아닙니다 — 대상 API 의 응답 형식을 확인하세요";
  }

  /**
   * 응답 항목이 있는데 응답 필드 매핑이 하나도 없을 때(WD-1045). Python 실행기 {@code
   * api_call_errors.no_field_mappings_message} 와 같은 문장이다 — 매핑 없이 저장된 스텝이 NPE 나 빈 행 적재 대신 이 문구로
   * 실패한다.
   */
  public static String noFieldMappings() {
    return "응답 필드 매핑이 없습니다 — 응답 필드를 저장할 컬럼 매핑을 하나 이상 지정하세요";
  }

  /**
   * 응답에 데이터 경로가 없을 때(WD-212). Python 실행기 {@code api_call_errors.data_path_not_found_message} 와 같은
   * 문장이다 — 실행기도 같은 상황을 「완료·0행」이 아니라 이 문구의 실패로 알린다.
   */
  public static String dataPathNotFound(String dataPath) {
    return "응답에서 데이터 경로를 찾을 수 없습니다: " + dataPath;
  }

  /**
   * 데이터 경로가 JSONPath 문법에 맞지 않을 때(WD-212). jayway 의 영어 원문은 싣지 않는다 — Python(jsonpath_ng) 원문과 달라 두 경로
   * 문구가 갈리기 때문이다. Python 실행기 {@code api_call_errors.data_path_invalid_message} 와 같은 문장.
   */
  public static String dataPathInvalid(String dataPath) {
    return "데이터 경로(JSONPath) 형식이 올바르지 않습니다: " + dataPath + " — 예: $.data.items";
  }

  /**
   * 응답 값을 출력 컬럼 타입으로 바꿀 수 없을 때(WD-431 — 예전엔 그 행을 조용히 건너뛰고 스텝은 「완료」였다). Python 실행기 {@code
   * api_call_errors.value_conversion_message} 와 같은 문장이다.
   *
   * @param rowNumber 응답 데이터에서의 행 번호(1부터, 페이지를 넘어 이어 센다)
   * @param field 응답 필드 이름(매핑의 sourceField)
   * @param column 출력 컬럼 이름(매핑의 targetColumn)
   * @param valueText 값의 Python {@code str()} 표기(자르기 전 — 여기서 {@link ValueConversion#excerpt} 로 자른다)
   * @param dtype 출력 컬럼 타입
   */
  public static String valueConversion(
      int rowNumber, String field, String column, String valueText, String dtype) {
    return "응답 데이터의 "
        + rowNumber
        + "번째 행 '"
        + field
        + "' 필드 값 '"
        + ValueConversion.excerpt(valueText)
        + "' 을(를) '"
        + column
        + "' 컬럼의 "
        + ValueConversion.target(dtype)
        + " 변환할 수 없습니다"
        + ValueConversion.hint(dtype)
        + " — 필드 매핑의 타입·형식을 확인하세요";
  }

  /**
   * 필드 매핑의 날짜 형식 패턴이 잘못됐을 때(WD-431) — 값 변환 실패와 구분한다. Python 실행기 {@code
   * api_call_errors.invalid_date_format_message} 와 같은 문장이다.
   */
  public static String invalidDateFormat(String field, String pattern) {
    return "'" + field + "' 필드 매핑의 날짜 형식 '" + pattern + "' 이(가) 올바르지 않습니다 — 필드 매핑 설정을 확인하세요";
  }

  /**
   * 필드 매핑의 원본 시간대가 잘못됐을 때(WD-431) — 예전엔 Java 경로는 행을 건너뛰고 Python 실행기는 조용히 무시했다. Python 실행기 {@code
   * api_call_errors.invalid_timezone_message} 와 같은 문장이다.
   */
  public static String invalidTimezone(String field, String timezone) {
    return "'" + field + "' 필드 매핑의 시간대 '" + timezone + "' 이(가) 올바르지 않습니다 — 필드 매핑 설정을 확인하세요";
  }

  public static String interrupted() {
    return "재시도 대기 중 실행이 중단되었습니다";
  }

  /**
   * 재시도를 다 쓰고도 실패했을 때의 문구. 마지막 실패 원인을 반드시 담는다 — 예전에는 원인이 cause 에만 있어 사용자는 「N retries」만 봤다. 재시도 0회
   * 설정이면 「0회 재시도 후에도」가 어색하므로 「API 호출에 실패했습니다: 원인」으로 쓴다.
   */
  public static String retriesExhausted(int retries, String lastError) {
    if (retries <= 0) {
      return "API 호출에 실패했습니다: " + lastError;
    }
    return "API 호출이 " + retries + "회 재시도 후에도 실패했습니다 — 마지막 오류: " + lastError;
  }

  // ---------------------------------------------------------------------------
  // 예외 분류
  // ---------------------------------------------------------------------------

  /**
   * 예외를 사용자 문구로 바꾼다. {@code block()}·WebClient 가 원인을 여러 겹 감싸므로 원인 사슬을 따라가며 분류한다.
   *
   * <p>타임아웃을 {@link ConnectException} 보다 먼저 본다 — netty 의 연결 타임아웃({@code ConnectTimeoutException})이
   * {@code ConnectException} 을 상속해, 순서가 바뀌면 타임아웃이 「연결이 거부되었습니다」로 보인다.
   *
   * <p>{@link WebClientResponseException} 의 메시지는 {@code 401 Unauthorized from GET
   * http://…?serviceKey=…} 처럼 쿼리 포함 URL 을 담으므로 절대 그대로 쓰지 않고 상태 코드로만 문구를 만든다.
   *
   * <p>전송 오류는 {@link RedirectFollower} 가 실패한 홉 안에서 그 홉의 호스트로 이 메서드를 불러 문구를 만들어 둔다(WD-693) — 호출부는 그
   * 문구({@link SafeUserMessage})를 그대로 받으므로 호스트를 넘길 필요가 없다({@link #describe(Throwable, int)}).
   *
   * @param timeoutMs 이 요청에 건 시간 제한(타임아웃 문구용)
   * @param host 실패한 요청의 대상 호스트(DNS 실패 문구용, null 이면 「알 수 없음」)
   */
  public static String describe(Throwable error, int timeoutMs, String host) {
    // 1) 이미 사용자 문구를 담은 예외(SafeUserMessage 표지, WD-693)는 그대로 — 가장 바깥 것을 쓴다. 범용
    // ExternalServiceException
    // 은 다른 곳의 원문(URL·쿼리 키 포함 가능)일 수 있어 표지가 없으면 아래 일반 분류를 거친다.
    for (Throwable c = error; c != null; c = next(c)) {
      if (c instanceof SafeUserMessage) {
        return c.getMessage();
      }
      if (c instanceof WebClientResponseException wre) {
        return httpStatus(wre.getStatusCode().value());
      }
      if (c instanceof DataBufferLimitException) {
        return responseTooLarge();
      }
    }
    // 2) 타임아웃(연결 타임아웃 포함)을 연결 오류보다 먼저 본다.
    for (Throwable c = error; c != null; c = next(c)) {
      if (isTimeout(c)) {
        return timeout(timeoutMs);
      }
    }
    // 3) 연결 오류·DNS 실패.
    for (Throwable c = error; c != null; c = next(c)) {
      if (c instanceof UnknownHostException) {
        return unknownHost(host != null ? host : "알 수 없음");
      }
      if (c instanceof ConnectException) {
        String msg = c.getMessage();
        return msg != null && msg.toLowerCase(Locale.ROOT).contains("refused")
            ? connectionRefused()
            : connectionFailed();
      }
    }
    if (hasCause(error, WebClientRequestException.class)
        || hasCause(error, java.io.IOException.class)) {
      return connectionFailed();
    }
    // 4) 분류하지 못한 오류 — 바깥 예외 대신 근본 원인 메시지를 쓰되 URL 의 쿼리·userinfo 는 지운다.
    Throwable root = error;
    while (next(root) != null) {
      root = next(root);
    }
    String raw = root.getMessage() != null ? root.getMessage() : root.getClass().getSimpleName();
    return "API 호출 중 오류가 발생했습니다: " + redactUrlsInText(raw);
  }

  /**
   * 호스트를 모르는 호출부(미리보기·API 연결 테스트)용(WD-693). 대상 서버와 주고받다 난 전송 오류는 {@link RedirectFollower} 가 그 홉의
   * 호스트로 이미 문구를 만들어 {@link SafeUserMessage} 로 내므로, 여기 오는 나머지 오류에는 호스트가 필요 없다(DNS 실패면 「알 수 없음」).
   */
  public static String describe(Throwable error, int timeoutMs) {
    return describe(error, timeoutMs, null);
  }

  /** 시간 초과 예외인지(연결 타임아웃 포함) — 임베딩 실패 분류(WD-863)도 같은 판정을 쓴다. */
  public static boolean isTimeout(Throwable c) {
    return c instanceof java.util.concurrent.TimeoutException
        || c instanceof SocketTimeoutException
        || c instanceof io.netty.handler.timeout.TimeoutException
        || c instanceof io.netty.channel.ConnectTimeoutException;
  }

  /**
   * 원인 사슬에 코덱 버퍼 한도 초과({@link DataBufferLimitException})가 있는지(WD-1572) — 한도 값을 아는 호출부(미리보기)가 {@link
   * #describe} 의 한도 없는 문구 대신 한도를 밝힌 문구로 분류할 때 쓴다.
   */
  public static boolean isResponseTooLarge(Throwable error) {
    return hasCause(error, DataBufferLimitException.class);
  }

  private static boolean hasCause(Throwable error, Class<? extends Throwable> type) {
    for (Throwable c = error; c != null; c = next(c)) {
      if (type.isInstance(c)) return true;
    }
    return false;
  }

  /** 자기 자신을 cause 로 갖는 순환을 끊는다. */
  private static Throwable next(Throwable c) {
    Throwable cause = c.getCause();
    return cause == c ? null : cause;
  }

  // ---------------------------------------------------------------------------
  // URL 가리기
  // ---------------------------------------------------------------------------

  /**
   * 문구에 넣을 URL 을 「스킴://호스트[:포트]/경로」로 줄인다 — userinfo·쿼리·프래그먼트를 버린다. 쿼리에 API 키가 실릴 수 있기 때문이다(API_KEY
   * + placement=query). 해석할 수 없는 문자열이면 첫 {@code ?}·{@code #} 앞까지만 남긴다.
   */
  public static String redactUrl(String url) {
    // 가린 결과의 숨은 글자(ZWSP·RLO·탭 등)는 화면에서 안 보이거나 글자 순서를 뒤집으므로 %XX 로 보이게 한다(WD-1000).
    // 가리기(비밀값 제거)를 끝낸 뒤에 적용하므로 마스킹 결과는 달라지지 않는다.
    return RequestUrlEncoding.encodeHiddenForDisplay(redactUrlRaw(url));
  }

  /**
   * 숨은 글자 인코딩 전의 가리기 본체 — userinfo·쿼리·프래그먼트를 버린다. 저장 값의 사본(감사 등)에 쓴다 — 경로 글자를 %XX 로 바꾸지 않는다(호스트는
   * UrlAuthority 가 소문자로 다시 쓴다). 화면 문구에는 {@link #redactUrl} 을 쓴다. null 은 "" — redactUrl(null) 이 이 값을
   * 문구에 싣는다.
   */
  public static String redactUrlRaw(String url) {
    if (url == null) return "";
    try {
      URI uri = new URI(url);
      // 호스트·포트는 UrlAuthority 로 읽는다(WD-676, 밑줄 호스트). 결과는 스킴·호스트·포트·경로로만
      // 다시 만들어 userinfo 가 들어갈 자리가 없다.
      Optional<UrlAuthority> authority = UrlAuthority.of(uri);
      if (uri.getScheme() != null && authority.isPresent()) {
        StringBuilder sb = new StringBuilder();
        sb.append(uri.getScheme()).append("://").append(authority.get().host());
        if (authority.get().port() != -1) sb.append(':').append(authority.get().port());
        if (uri.getRawPath() != null) sb.append(uri.getRawPath());
        return sb.toString();
      }
    } catch (Exception ignored) {
      // 아래 문자열 자르기로 처리
    }
    int cut = url.length();
    int q = url.indexOf('?');
    int h = url.indexOf('#');
    if (q >= 0) cut = Math.min(cut, q);
    if (h >= 0) cut = Math.min(cut, h);
    return URL_USERINFO_IN_TEXT.matcher(url.substring(0, cut)).replaceAll("$1");
  }

  public static String redactUrl(URI uri) {
    return uri == null ? "" : redactUrl(uri.toString());
  }

  /** 자유 문장 안에 섞인 URL 의 쿼리·프래그먼트·userinfo 를 지운다. API 연결 「테스트」의 오류 문구도 같은 가리기를 쓰므로 공개한다(WD-177). */
  public static String redactUrlsInText(String text) {
    if (text == null) return "";
    String noQuery = URL_QUERY_IN_TEXT.matcher(text).replaceAll("$1");
    return URL_USERINFO_IN_TEXT.matcher(noQuery).replaceAll("$1");
  }

  /** 밀리초를 「30」「0.3」「1.5」 같은 초 표기로. */
  static String seconds(int ms) {
    return BigDecimal.valueOf(ms, 3).stripTrailingZeros().toPlainString();
  }
}
