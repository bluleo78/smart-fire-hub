package com.smartfirehub.pipeline.service;

import com.smartfirehub.apiconnection.dto.ApiConnectionResponse;
import com.smartfirehub.apiconnection.service.ApiConnectionService;
import com.smartfirehub.apiconnection.service.AuthQueryMasker;
import com.smartfirehub.apiconnection.service.BaseUrlQuerySecrets;
import com.smartfirehub.apiconnection.service.UrlUtils;
import com.smartfirehub.pipeline.dto.ApiCallPreviewRequest;
import com.smartfirehub.pipeline.dto.ApiCallPreviewResponse;
import com.smartfirehub.pipeline.service.executor.ApiCallAuth;
import com.smartfirehub.pipeline.service.executor.ApiCallConfig;
import com.smartfirehub.pipeline.service.executor.ApiCallErrorMessages;
import com.smartfirehub.pipeline.service.executor.ApiCallException;
import com.smartfirehub.pipeline.service.executor.ApiCallExecutor;
import com.smartfirehub.pipeline.service.executor.JsonResponseParser;
import com.smartfirehub.pipeline.service.executor.MethodOverrideNames;
import com.smartfirehub.pipeline.service.executor.RedirectFollower;
import com.smartfirehub.pipeline.service.executor.RequestUrlEncoding;
import com.smartfirehub.pipeline.service.executor.SsrfProtectionService;
import com.smartfirehub.pipeline.service.executor.SsrfSafeHttpClientFactory;
import java.math.BigDecimal;
import java.net.URI;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

@Service
@lombok.extern.slf4j.Slf4j
public class ApiCallPreviewService {

  private static final int DEFAULT_TIMEOUT_MS = 30_000;
  private static final int MAX_RAW_JSON_BYTES = 10 * 1024; // 10 KB
  private static final int MAX_PREVIEW_ROWS = 5;

  /** 원본 모드에서 문자열 칸(중첩 값은 JSON 문자열)의 최대 글자 수 — rawJson 10KB 상한을 칸으로 우회하지 않게 한다(WD-947). */
  private static final int MAX_RAW_CELL_CHARS = 500;

  /** 원본 모드 columns 의 최대 개수(처음 나온 순서) — 키가 수천 개인 항목이 응답을 부풀리지 않게 한다(WD-947). */
  private static final int MAX_RAW_COLUMNS = 100;

  /** 원본 모드 중첩 값(Map/List)을 JSON 문자열 칸으로 바꾼다(스레드 안전, 저장소 관례의 Jackson 2 기본값). */
  private static final ObjectMapper RAW_MAPPER = JsonMapper.builderWithJackson2Defaults().build();

  /** 미리보기가 대상에 보낼 수 있는 메서드(WD-969) — 편집기 범위와 같다. */
  private static final Set<String> PREVIEW_METHODS = Set.of("GET", "POST");

  private final SsrfProtectionService ssrfProtectionService;
  private final JsonResponseParser jsonResponseParser;
  private final ApiConnectionService apiConnectionService;

  /** 미리보기 클라이언트의 바탕 빌더(공유 빌더) — {@link #client()} 가 요청마다 복제해 쓴다. */
  private final WebClient.Builder webClientBuilder;

  /** 접속 시점 SSRF 검사가 걸린 HttpClient 를 주는 팩토리 — {@link #client()} 가 요청마다 부른다(WD-797). */
  private final SsrfSafeHttpClientFactory ssrfSafeHttpClientFactory;

  public ApiCallPreviewService(
      SsrfProtectionService ssrfProtectionService,
      JsonResponseParser jsonResponseParser,
      ApiConnectionService apiConnectionService,
      WebClient.Builder webClientBuilder,
      SsrfSafeHttpClientFactory ssrfSafeHttpClientFactory) {
    this.ssrfProtectionService = ssrfProtectionService;
    this.jsonResponseParser = jsonResponseParser;
    this.apiConnectionService = apiConnectionService;
    this.webClientBuilder = webClientBuilder;
    this.ssrfSafeHttpClientFactory = ssrfSafeHttpClientFactory;
  }

  /**
   * 자동 리다이렉트를 끈 클라이언트 — 따라가기는 {@link RedirectFollower} 가 홉마다 검사하며 한다(WD-693). withoutAutoRedirect 가
   * 주입받은 공유 빌더를 복제해 쓴다.
   *
   * <p>커넥터는 {@link SsrfSafeHttpClientFactory} 의 HttpClient 다(WD-613) — 첫 요청과 모든 리다이렉트 홉에서 접속할 IP 를
   * 다시 검사해, 사전 검사(validateUrl) 뒤 DNS 재바인딩으로 내부 주소가 나와도 접속하지 않는다. 막히면 RedirectFollower 가 사전 검사와 같은
   * 문구의 SsrfException 으로 낸다.
   *
   * <p><b>요청마다 새로 만든다(WD-797).</b> 예전에는 서비스가 만들어질 때 한 번 만들어, 그때 넣은 접속 검사 해석기가 Spring 컨텍스트 재시작(전역 루프
   * 자원 폐기·재생성) 뒤 종료된 이벤트 루프에 묶여 미리보기가 시간 초과로 실패했다. API 연결 테스트({@code
   * ApiConnectionService.healthCheckClient()})와 같은 모양이다 — HttpClient 는 전역 연결 풀·이벤트 루프를 공유하고 빌더는 복제라
   * 비용이 작다.
   */
  private WebClient client(int maxResponseSizeMb) {
    // WD-1572: 응답 크기 한도를 코덱 상한으로 건다 — 기본 256KB 버퍼로 두면 실행(스텝 한도, 기본 10MB)이 받는 응답을
    // 미리보기만 못 받는다. 실행(ApiCallExecutor.noRedirectClient)과 같은 오버로드를 써 한도 클라이언트를 한 곳에서 만든다.
    return RedirectFollower.withoutAutoRedirect(
            webClientBuilder, ssrfSafeHttpClientFactory, maxResponseSizeMb)
        .build();
  }

  /**
   * 미리보기가 쓰는 실효 응답 한도(MB)를 정한다(WD-1572, WD-810). 저장 상한(MAX_MAX_RESPONSE_SIZE_MB)을 넘으면 상한으로 깎는다(없을
   * 때의 기본값은 호출부 한 곳에서 정한다). 실행은 옛 스텝 호환으로 1~2047 을 돌리지만 미리보기는 요청 본문 값을 그대로 믿으면 호출자 누구나 한 번에 약 2GB 를
   * 버퍼링시킬 수 있어 WD-810 이 막은 메모리 위험이 되살아난다. 거절하면 옛 스텝(101~2047)을 미리보기 못 하므로 깎아서 받는다. 범위 밖 값 거절은 호출자가
   * 이 값을 쓰기 전에 원래 요청 값으로 먼저 한다.
   */
  static int previewMaxResponseSizeMb(int requested) {
    return Math.min(requested, ApiCallExecutor.MAX_MAX_RESPONSE_SIZE_MB);
  }

  public ApiCallPreviewResponse preview(ApiCallPreviewRequest request) {
    String resolvedRequestUrl = null;
    // 오류 문구 분류용(WD-150) — 타임아웃 문구의 초. 전송 오류의 호스트는 RedirectFollower 가 실패한 홉의 것으로 문구에 넣어 둔다(WD-693).
    int timeoutMs = request.timeoutMs() != null ? request.timeoutMs() : DEFAULT_TIMEOUT_MS;
    // 오류 문구에서 가릴 비밀(WD-177) — 인증 설정을 읽은 뒤에 채운다. BASIC 은 비밀번호와 Base64 덩어리 둘이다(WD-681).
    AuthQueryMasker.SentSecrets authSecret = AuthQueryMasker.SentSecrets.NONE;
    // 응답 크기 한도(MB, WD-1572) — 없으면 실행 기본값. 오류 문구 분류에도 쓰므로 try 밖에 둔다.
    int requestedMaxMb =
        request.maxResponseSizeMb() != null
            ? request.maxResponseSizeMb()
            : ApiCallExecutor.DEFAULT_MAX_RESPONSE_SIZE_MB;
    // 범위 안이면 저장 상한으로 깎은 실효 한도, 범위 밖이면 아래 검사가 막으므로 값은 쓰이지 않는다. 기본값은 위 한 곳에서만 정한다.
    int maxResponseSizeMb = previewMaxResponseSizeMb(requestedMaxMb);
    try {
      // 범위 밖 한도(0·음수·int 곱셈이 넘치는 값)는 대상 서버를 부르기 전에 실행과 같은 문구로 막는다(WD-1572).
      if (!ApiCallExecutor.isRunnableMaxResponseSizeMb(requestedMaxMb)) {
        throw new ApiCallException(ApiCallErrorMessages.maxResponseSizeOutOfRange());
      }

      // 0. 미리보기 지원 메서드(WD-969) — GET·POST 밖은 대상을 부르기 전에 안내한다.
      //    받은 메서드를 그대로 보내면 편집기·에이전트 안내 밖의 PUT·DELETE 가 확인 없이 쓰기가 된다
      //    (쓰기 미리보기의 확인 절차는 WD-946 이 맡는다). 값 정리는 RedirectFollower.resolveMethod 한 곳에서 한다
      //    — 비어 있으면 GET(«요청한  요청을…» 처럼 이름이 빠진 거절이 뜨던 원인), 표준이 아니면 안내 오류(WD-969 리뷰 후속).
      String previewMethod = RedirectFollower.resolveMethod(request.method()).name();
      if (!PREVIEW_METHODS.contains(previewMethod)) {
        throw new ApiCallException(ApiCallErrorMessages.unsupportedPreviewMethod(previewMethod));
      }

      // 1. URL 결정: apiConnectionId가 있으면 connection.baseUrl + request.url()을 path로 해석
      // 연결은 한 번만 읽어 URL·빈 비밀 검사(방식·이름)에 함께 쓴다.
      ApiConnectionResponse conn =
          request.apiConnectionId() != null
              // 호출 URL 은 저장 원문 baseUrl 로 만든다(WD-681) — 표시용 resolvedUrl 은 아래에서 사용자 정보를 가린다.
              ? apiConnectionService.getByIdForCall(request.apiConnectionId())
              : null;
      String resolvedUrl = resolvePreviewUrl(request, conn);
      // 실행기(httpx)와 같은 URL 을 받도록 공백·한글을 한 번만 인코딩한다 — 검사·URI 조립이 공백에서 실패하지 않게(WD-936).
      resolvedUrl = RequestUrlEncoding.encodePathAndQuery(resolvedUrl);
      // 주소 쿼리의 비밀 값은 대상이 응답에 되울릴 수 있어 화면용 가림에 더한다(WD-1999) — 인증 설정을 읽기 전의 오류 문구도 같이 가린다.
      List<BaseUrlQuerySecrets.EchoedSecret> urlSecrets =
          BaseUrlQuerySecrets.echoedSecrets(resolvedUrl);
      authSecret = authSecret.withEchoedSecrets(urlSecrets);

      // 2. SSRF guard
      ssrfProtectionService.validateUrl(resolvedUrl);

      // 3. Resolve auth config — 연결·설정을 한 번만 풀어(ApiCallAuth.resolve, WD-647) 검사·쿼리·헤더·가림 모두 이 값으로
      //    한다. 방식은 연결의 auth_type 컬럼(없으면 설정 안의 authType), 키·우선순위·정리는 실행(Java·Python 실행기)과 같다.
      Map<String, String> authConfig = resolveAuthConfig(request);
      ApiCallAuth.ResolvedAuth auth = ApiCallAuth.resolve(conn, authConfig);
      // 응답 본문·오류 문구에서 가릴 값은 실제로 보내는 비밀 전부다(WD-647) — 예전에는 쿼리 키만 가려, 헤더 키·Bearer 토큰을 되울리는 대상이면
      // 화면·AI 챗으로 원문이 나갔다.
      authSecret = auth.sentSecrets().withEchoedSecrets(urlSecrets);

      // 비밀이 비었거나(WD-639) 헤더 이름을 쓸 수 없으면(WD-647) 대상 서버를 부르지 않고 안내한다 — URL 조립보다 먼저 본다. 예전에는 URL
      // 조립 오류가 먼저 나 빈 비밀 안내가 가려졌다. 다른 실패처럼 표시 URL 도 돌려주되, 인코딩 뒤에도 만들 수 없는 경우(제어 문자·잘못된 %·주소 등)만
      // null 이다.
      // 원래 인증 Map 도 넘겨 공백만 다른 추가 헤더 키 겹침(WD-753 리뷰)도 본다 — 푼 값에서는 이미 합쳐져 보이지 않는다.
      String authProblem =
          ApiCallAuth.describeProblem(auth, authConfig, conn != null ? conn.name() : null);
      if (authProblem != null) {
        return new ApiCallPreviewResponse(
            false,
            null,
            List.of(),
            List.of(),
            0,
            authProblem,
            displayUrlOrNull(resolvedUrl, request.queryParams()),
            0,
            0);
      }

      // 4~5. Build URI(정적 쿼리 + 쿼리 인증 키) — 호출용(키 원문)과 응답용(키 가림)을 함께 만든다(WD-177). 응답의 resolvedUrl 은
      //    화면·AI 챗으로 나가므로 인증 쿼리 키를 ****XXXX 로 가린 표시용 URL 이다. 키는 연결 테스트·실행과 같은 공용 규칙
      //    (ResolvedAuth.buildUrls, WD-657)으로 한 번만 인코딩한다(WD-182). 정적 쿼리 값에 쿼리에 쓸 수 없는 문자가 있으면 원문 없는
      //    고정 문구로 실패한다.
      AuthQueryMasker.AuthQueryUrls urls =
          auth.buildUrls(
              resolvedUrl, request.queryParams() != null ? request.queryParams() : Map.of());
      URI requestUri = urls.callUri();
      // 표시용 URL 은 옛 연결·주소에 직접 쓴 사용자 정보(아이디:비밀번호@)의 비밀번호도 가려져 있다(WD-681, AuthQueryMasker.build).
      // 한글 등 비ASCII 는 사람이 읽게 글자로 되돌려 보인다 — ASCII 이스케이프는 보낸 그대로(WD-936 리뷰 후속).
      resolvedRequestUrl = RequestUrlEncoding.toDisplayUrl(urls.displayUrl());

      // 5-1. GET 미리보기의 메서드 변경 이름 차단(WD-970) — 저장 연결(API_KEY 헤더 이름·추가 헤더·baseUrl 쿼리)이나 요청에서 온
      //    X-HTTP-Method-Override 헤더·_method 쿼리는 대상 서버가 GET 을 DELETE 등 쓰기로 바꿔 처리하게 한다. GET 은 쓰기 확인
      //    없이 나가므로 부르기 전에 이름만 알리고 거절한다(값·비밀은 문구에 넣지 않는다). 헤더를 쿼리보다 먼저 본다. POST 는 건드리지 않는다.
      //    던진 ApiCallException 은 아래 catch 가 같은 문구·resolvedRequestUrl 의 실패 응답으로 바꾼다.
      if ("GET".equals(previewMethod)) {
        List<String> headerNames = new ArrayList<>();
        if (request.headers() != null) headerNames.addAll(request.headers().keySet());
        auth.applyHeaders((n, v) -> headerNames.add(n));
        MethodOverrideNames.findOverrideHeader(headerNames)
            .ifPresent(
                name -> {
                  throw new ApiCallException(
                      ApiCallErrorMessages.methodOverrideInGetPreview(name, true));
                });
        rejectGetMethodOverrideQuery(previewMethod, requestUri);
      }

      // 6. Execute HTTP request — Netty 가 못 부르는 호스트(밑줄 등)는 RedirectFollower 가 첫 홉부터 홉마다 요청 전에 고정
      // 문구로
      //    막는다(WD-676·WD-693).
      String responseBody = executeRequest(requestUri, request, auth, timeoutMs, maxResponseSizeMb);

      // 7. 응답을 가린다 — (WD-177) 응답이 요청 파라미터·헤더를 되울려 보낸 비밀이 담겨 올 수 있다. rawJson 과 결과 행(previewRows)을 이
      //    가린 본문 하나로 만든다(WD-657) — 예전에는 rawJson 만 가리고 행은 원문 본문으로 만들어, httpbin /headers 같은 echo 응답에서
      //    「Authorization: Bearer <원문>」 이 행으로 화면·AI 챗에 나갔다. 가린 뒤 자른다(자른 뒤 가리면 경계에 걸친 앞부분이 남는다).
      //    BASIC 비밀번호(WD-681 리뷰)는 SMTP 와 같은 규칙으로 화면 원문(rawJson)에서만 지운다 — 결과 행 본문에서 지우면
      //    「admin」 같은 짧은 낱말 비밀번호가 응답의 같은 글자를 모두 바꿔 행이 망가진다. 결과 행에서는 값 전체가 비밀번호인 칸만 가린다(maskRows).
      //    rawJson 은 이미 가린 본문에 비밀번호 규칙만 더한다 — 본문을 두 번 가리지 않는다.
      String maskedBody = authSecret.maskBody(responseBody);
      String rawJson =
          truncate(authSecret.maskPasswordInMaskedBody(maskedBody), MAX_RAW_JSON_BYTES);

      // 8~9. 응답 파싱 — dataPath가 비어있으면 루트($)로 대체
      String effectiveDataPath =
          (request.dataPath() == null || request.dataPath().isBlank()) ? "$" : request.dataPath();

      // 쓸 만한 매핑(sourceField 가 있는 것)이 하나도 없으면 원본 모드(WD-947) — 항목의 최상위 필드를 그대로 행·열로 돌려줘,
      // 사용자·AI 가 그 이름으로 매핑을 만들 수 있게 한다. 예전에는 매핑이 없으면 행이 빈 객체, 열이 빈 목록이라 매핑할 근거가 없었다.
      // 매핑이 하나라도 있으면 지금 동작(매핑 결과) 그대로다.
      List<Map<String, Object>> previewRows;
      List<String> columns;
      int totalExtractedRows;
      int totalColumns;
      int hiddenColumns = 0;
      // authSecret 은 인증 처리 중 재대입되므로, 이후 두 분기(매핑·원본)가 가림에 함께 쓰는 값은 변하지 않는 사본으로 고정한다.
      final AuthQueryMasker.SentSecrets secret = authSecret;
      if (hasUsableMapping(request.fieldMappings())) {
        // 소스가 null·빈칸인 매핑은 열 목록·표시 행에서만 뺀다 — 값 없는 빈 열이 미리보기에 끼지 않게(WD-1008). 파싱은 실행과 똑같이
        // 전체 매핑으로 한다(소스 null 매핑 + 객체 아닌 항목은 실행이 실패하므로 미리보기도 같게 실패해야 한다).
        List<ApiCallPreviewRequest.FieldMappingPreview> usable =
            request.fieldMappings().stream().filter(ApiCallPreviewService::isUsableSource).toList();
        List<ApiCallConfig.FieldMapping> fieldMappings = toFieldMappings(request.fieldMappings());
        // 원본 항목 — 행 i 가 항목 i 에서 나온다(parseAndMap 과 같은 항목·순서). 변환으로 문자열이 된 중첩 칸을 찾는 데 쓴다.
        List<?> items = jsonResponseParser.parseItems(maskedBody, effectiveDataPath);
        // 타입·날짜 형식·시간대 검사(항목이 0개면 생략)는 parseAndMap 이 전체 매핑으로 실행과 같게 한다.
        List<Map<String, Object>> allRows =
            jsonResponseParser.parseAndMap(maskedBody, effectiveDataPath, fieldMappings, null, 0);
        columns =
            usable.stream().map(ApiCallPreviewRequest.FieldMappingPreview::targetColumn).toList();
        totalColumns = columns.size();
        totalExtractedRows = allRows.size();
        List<Map<String, Object>> shownRows =
            secret.maskRows(
                allRows.size() > MAX_PREVIEW_ROWS ? allRows.subList(0, MAX_PREVIEW_ROWS) : allRows);
        // 객체·배열 칸은 원본 모드와 같이 가리고 500자로 자른다(WD-1008). 원본이 객체·배열인데 TEXT 등으로 변환돼 문자열이 된 칸도
        // 같은 대상이다 — 변환된 글(실행이 저장할 값)은 그대로 두고 글 속 비밀번호를 가린 뒤 자른다. 스칼라 원본 칸은 maskRows 만(WD-681).
        previewRows = new ArrayList<>(shownRows.size());
        for (int i = 0; i < shownRows.size(); i++) {
          Object item = items.get(i);
          Map<String, Object> row = shownRows.get(i);
          Map<String, Object> safe = new LinkedHashMap<>();
          for (ApiCallPreviewRequest.FieldMappingPreview m : usable) {
            String target = m.targetColumn();
            if (!row.containsKey(target)) continue;
            Object cell = row.get(target);
            Object source = item instanceof Map<?, ?> im ? im.get(m.sourceField()) : null;
            boolean nestedSource = source instanceof Map<?, ?> || source instanceof List<?>;
            if (cell != null
                && (isWholePassword(secret, source) || isWholePassword(secret, cell))) {
              // 원본 값이나 변환된 값 전체가 비밀번호면 가린다 — 숫자로 온 123456·지수로 바뀐 소수·INTEGER 로 앞자리 0 이 빠진 "00123456"
              // 처럼 maskRows(문자열 칸만 봄)가 놓치는 칸까지(WD-1008 반려). 부분 일치는 가리지 않는다 — 매핑 모드 스칼라는 전체
              // 일치(WD-681)다.
              safe.put(target, AuthQueryMasker.PASSWORD_MASK);
            } else if (cell instanceof Map<?, ?> || cell instanceof List<?>) {
              safe.put(target, nestedCell(secret, cell));
            } else if (nestedSource && cell != null) {
              // 표시 전용 글이다 — 가린 글은 실행이 저장할 값과 이스케이프가 다를 수 있다.
              safe.put(
                  target, truncateChars(secret.maskPasswordInMaskedBody(String.valueOf(cell))));
            } else if (cell instanceof String str) {
              // 아주 긴 문자열 칸도 원본 모드처럼 자른다(rawJson 상한 우회 방지). 전체 일치 비밀번호 가림(WD-681)은 maskRows 가 이미 했다.
              safe.put(target, truncateChars(str));
            } else if (cell instanceof Number) {
              // 500자 넘는 큰 수는 원본 모드처럼 잘린 문자열로 바꾼다(rawJson 상한 우회 방지, WD-1008 반려). 비밀번호 가림은 위 갈래가 했다.
              String text = plainNumberText(cell);
              safe.put(target, text.length() > MAX_RAW_CELL_CHARS ? truncateChars(text) : cell);
            } else {
              safe.put(target, cell);
            }
          }
          previewRows.add(safe);
        }
      } else {
        JsonResponseParser.RawItems rawItems =
            jsonResponseParser.parseRawItems(maskedBody, effectiveDataPath);
        // 요청에 (소스 필드가 빈) 매핑이 있어도 실행은 타입·날짜 형식을 검사한다 — 항목이 있으면 같은 검사를 해 미리보기만 통과하는 일을 막는다.
        if (request.fieldMappings() != null
            && !request.fieldMappings().isEmpty()
            && rawItems.total() > 0) {
          jsonResponseParser.validateMappings(toFieldMappings(request.fieldMappings()));
        }
        List<Map<String, Object>> items = rawItems.objects();
        totalExtractedRows = rawItems.total();

        // 항목마다 키가 다를 수 있어 앞 5행이 아니라 모든 항목의 키를 처음 나온 순서대로 모은다. 비밀이 든 키(usableRawKey)는 뺀다.
        // 합집합은 상한 없이 세어 전체 열 수(totalColumns)로 알리고, columns 는 그중 앞 MAX_RAW_COLUMNS 개만 둔다(WD-947 리뷰).
        // 비밀이 들었거나 이름이 너무 길어(500자 초과) 뺀 서로 다른 키는 hiddenColumns 로 센다.
        Set<String> allKeys = new LinkedHashSet<>();
        Set<String> hiddenKeys = new LinkedHashSet<>();
        for (Map<String, Object> item : items) {
          for (String k : item.keySet()) {
            if (usableRawKey(secret, k)) allKeys.add(k);
            else hiddenKeys.add(k);
          }
        }
        hiddenColumns = hiddenKeys.size();
        totalColumns = allKeys.size();
        Set<String> rawKeys = new LinkedHashSet<>();
        for (String k : allKeys) {
          if (rawKeys.size() >= MAX_RAW_COLUMNS) break;
          rawKeys.add(k);
        }
        columns = List.copyOf(rawKeys);

        // 미리보기 행만 처리한다 — 열 상한을 행에도 적용하고, 값은 한 번에 가림·자르기한다.
        previewRows = new ArrayList<>();
        for (Map<String, Object> item :
            items.subList(0, Math.min(items.size(), MAX_PREVIEW_ROWS))) {
          Map<String, Object> safe = new LinkedHashMap<>();
          for (Map.Entry<String, Object> e : item.entrySet()) {
            if (!rawKeys.contains(e.getKey())) continue;
            safe.put(e.getKey(), rawCell(secret, e.getValue()));
          }
          previewRows.add(safe);
        }
      }

      return new ApiCallPreviewResponse(
          true,
          rawJson,
          previewRows,
          columns,
          totalExtractedRows,
          null,
          resolvedRequestUrl,
          totalColumns,
          hiddenColumns);

    } catch (Exception e) {
      // 실행(ApiCallExecutor)과 같은 분류·문구를 쓴다(WD-150) — 예전에는 e.getMessage() 를 그대로 돌려줘 같은 연결 거부가
      // 실행 상세와 다르게(「Connection refused: …」) 보였고, 4xx 는 WebClientResponseException 메시지에 쿼리로 붙인
      // API 키가 담긴 URL 이 그대로 노출됐다. 로그에도 원문 메시지 대신 같은 문구를 남긴다(스택은 debug 로만).
      // 분류하지 못한 원문 메시지에 키가 실려 올 수 있어 인증 쿼리 키(원문·인코딩형)도 가린다(WD-177).
      // 한도 초과(DataBufferLimitException)는 describe() 가 한도 없는 문구로 내므로 한도를 밝힌 문구로 먼저 분류한다(WD-1572).
      String raw =
          ApiCallErrorMessages.isResponseTooLarge(e)
              ? responseTooLargeMessage(requestedMaxMb, maxResponseSizeMb)
              : ApiCallErrorMessages.describe(e, timeoutMs);
      String message = authSecret.scrubText(raw);
      log.warn("[Preview] 실패: {} ({})", message, e.getClass().getSimpleName());
      log.debug("[Preview] 실패 상세", e);
      return new ApiCallPreviewResponse(
          false, null, List.of(), List.of(), 0, message, resolvedRequestUrl, 0, 0);
    }
  }

  // ── private helpers ────────────────────────────────────────────────────────

  /**
   * 응답 크기 초과 문구(WD-1572) — 깎인 한도(옛 스텝 101~2047MB)면 스텝 한도가 실행에서는 그대로 쓰인다고 밝힌다. 「제한을 늘리라」는 일반 문구가 이미
   * 넉넉한 스텝 한도에는 맞지 않기 때문이다.
   */
  private static String responseTooLargeMessage(int requestedMaxMb, int effectiveMaxMb) {
    return requestedMaxMb > effectiveMaxMb
        ? ApiCallErrorMessages.previewResponseTooLarge(effectiveMaxMb, requestedMaxMb)
        : ApiCallErrorMessages.responseTooLarge(effectiveMaxMb);
  }

  /**
   * 원본 모드 키를 열·행에 쓸 수 있는지(WD-947 리뷰). BASIC 비밀번호를 부분 문자열로 품은 키, 또는 본문 가림이 보낸 비밀(쿼리 키·헤더 키·토큰)을 이미
   * 가린 흔적({@code ****})을 품은 키, 또는 {@link #MAX_RAW_CELL_CHARS} 자를 넘는 키는 가려 둬도 매핑할 수 없고 자동 채움이 설정에
   * 저장하므로 아예 뺀다.
   */
  private static boolean usableRawKey(AuthQueryMasker.SentSecrets secret, String key) {
    if (key.length() > MAX_RAW_CELL_CHARS) return false;
    if (key.contains(AuthQueryMasker.PASSWORD_MASK)) return false;
    return key.equals(secret.maskPasswordInMaskedBody(key));
  }

  /**
   * GET 으로 나가는 주소의 쿼리에 메서드 변경 이름(_method 등)이 있으면 거절한다(WD-970) — 첫 요청 검사와 리다이렉트 홉 검사({@code
   * RedirectFollower.Request#hopCheck})가 같이 쓴다. GET 이 아니면 아무것도 하지 않는다(POST 는 범위 밖). 던진
   * ApiCallException 은 사용자 문구라 미리보기 실패 응답에 그대로 나온다. 이름만 문구에 넣고 값·비밀은 넣지 않는다.
   */
  private static void rejectGetMethodOverrideQuery(String method, URI uri) {
    if (!"GET".equals(method)) return;
    MethodOverrideNames.findOverrideQuery(uri)
        .ifPresent(
            name -> {
              throw new ApiCallException(
                  ApiCallErrorMessages.methodOverrideInGetPreview(name, false));
            });
  }

  /**
   * 프리뷰 요청의 최종 URL을 결정한다.
   *
   * <p>apiConnectionId가 있으면 connection.baseUrl + request.url()을 path로 결합한다. 없으면 request.url()을 그대로
   * 사용한다.
   */
  private String resolvePreviewUrl(ApiCallPreviewRequest request, ApiConnectionResponse conn) {
    if (conn != null) {
      return UrlUtils.joinUrl(conn.baseUrl(), request.url());
    }
    return request.url();
  }

  /**
   * 인증 문제로 부르지 않을 때 돌려줄 표시용 URL — 정적 쿼리만 붙인다(인증 키는 붙이지 않는다). 기준 URL 을 만들 수 없으면(제어 문자·잘못된 %·주소 등 —
   * 공백·한글은 WD-936 으로 미리 인코딩된다) null — 그 경우에도 인증 문제 안내가 URL 오류보다 먼저다(WD-647).
   */
  private String displayUrlOrNull(String resolvedUrl, Map<String, String> queryParams) {
    try {
      // 사용자 정보의 비밀번호는 build 가 가린다(WD-681).
      return RequestUrlEncoding.toDisplayUrl(
          AuthQueryMasker.build(resolvedUrl, queryParams, null, null).displayUrl());
    } catch (AuthQueryMasker.InvalidRequestUrlException e) {
      return null;
    }
  }

  private Map<String, String> resolveAuthConfig(ApiCallPreviewRequest request) {
    if (request.apiConnectionId() != null) {
      return apiConnectionService.getDecryptedAuthConfig(request.apiConnectionId());
    }
    if (request.inlineAuth() != null) {
      return request.inlineAuth();
    }
    return null;
  }

  /**
   * 대상 서버를 부른다 — 리다이렉트는 실행(ApiCallExecutor)과 같은 {@link RedirectFollower} 로 따라간다(WD-693): 홉마다 SSRF
   * 검사, 메서드·본문 규칙(RedirectLocations.keepsMethodAndBody), 다른 출처 홉의 인증 떼기, 최대 홉 수·프래그먼트 제거. 예전에는 기본
   * WebClient(따라가지 않음)라 3xx 본문을 미리보기로 보여 실행 결과와 달랐다. 응답 표시 URL 은 처음 요청 주소 그대로다(마지막 홉 주소는 보이지 않는다).
   *
   * <p>시간 제한은 모든 홉을 합쳐 timeoutMs 한 번이다(WD-693) — 홉마다 걸면 사용자가 기다리는 한 번의 미리보기가 (최대 홉 수+1)×timeoutMs
   * 동안 붙잡힌다. 넘으면 예전과 같은 「응답 시간 초과(n초)」 문구다. 4xx·5xx 는 실행과 같은 예외·문구다.
   */
  private String executeRequest(
      URI uri,
      ApiCallPreviewRequest request,
      ApiCallAuth.ResolvedAuth auth,
      int timeoutMs,
      int maxResponseSizeMb) {
    // 메서드 값은 위 미리보기 게이트와 같은 한 곳에서 정한다(WD-969 리뷰 후속).
    String method = RedirectFollower.resolveMethod(request.method()).name();
    return RedirectFollower.follow(
            new RedirectFollower.Request(
                client(maxResponseSizeMb),
                ssrfProtectionService,
                method,
                uri,
                request.headers(),
                request.body(),
                auth,
                timeoutMs,
                // 모든 홉을 합쳐 timeoutMs 한 번
                false,
                // 4xx·5xx 는 실행과 같은 예외·문구
                true,
                // 리다이렉트 홉 검사(WD-970) — 첫 요청만 검사하면 Location: /data?_method=DELETE 로 돌려보내는 서버가 우회한다.
                // 다음 메서드가 GET 일 때만 본다(POST 를 유지하는 307·308 은 범위 밖; 303 으로 GET 이 되면 검사).
                ApiCallPreviewService::rejectGetMethodOverrideQuery))
        .getBody();
  }

  /** 요청 매핑 중 sourceField 가 null·빈칸이 아닌 것이 하나라도 있는지 — 없으면(null·빈 목록·빈칸 소스만) 원본 모드(WD-947). */
  private boolean hasUsableMapping(List<ApiCallPreviewRequest.FieldMappingPreview> previews) {
    return previews != null && previews.stream().anyMatch(ApiCallPreviewService::isUsableSource);
  }

  /** 매핑 소스가 null·빈칸이 아닌지 — 열로 보일 매핑인지와 원본 모드 여부를 같은 기준으로 가른다(WD-1008). */
  private static boolean isUsableSource(ApiCallPreviewRequest.FieldMappingPreview p) {
    return p.sourceField() != null && !p.sourceField().isBlank();
  }

  private List<ApiCallConfig.FieldMapping> toFieldMappings(
      List<ApiCallPreviewRequest.FieldMappingPreview> previews) {
    if (previews == null) return List.of();
    return previews.stream()
        .map(
            p ->
                // 날짜 형식·시간대는 요청이 준 값 그대로 넘긴다 — 실행과 같은 검사를 미리보기에서도 받게(없으면 null)
                new ApiCallConfig.FieldMapping(
                    p.sourceField(),
                    p.targetColumn(),
                    p.dataType(),
                    p.dateFormat(),
                    null,
                    p.sourceTimezone()))
        .toList();
  }

  /**
   * UTF-8 바이트 경계에서 안전하게 문자열을 자른다.
   *
   * <p>단순히 maxBytes 위치에서 자르면 한글 등 멀티바이트 문자의 중간을 잘라 깨진 문자(\uFFFD)가 생성될 수 있다. 이를 방지하기 위해 maxBytes
   * 위치부터 뒤로 이동하여 UTF-8 선행 바이트(문자 시작점, 0x80~0xBF 범위가 아닌 바이트)를 찾아 그 직전까지만 포함한다.
   *
   * <p>UTF-8 인코딩 규칙: - 1바이트 문자: 0x00~0x7F (ASCII) - 멀티바이트 연속 바이트: 0x80~0xBF (선행 바이트가 아님, 중간/끝 바이트)
   * - 멀티바이트 선행 바이트: 0xC0~0xFF (문자 시작점)
   *
   * @param s 원본 문자열 (null 허용)
   * @param maxBytes 최대 바이트 크기
   * @return maxBytes 이내로 안전하게 잘린 UTF-8 문자열
   */
  private String truncate(String s, int maxBytes) {
    if (s == null) return null;
    byte[] bytes = s.getBytes(java.nio.charset.StandardCharsets.UTF_8);
    if (bytes.length <= maxBytes) return s;

    // maxBytes 위치에서 뒤로 이동하며 UTF-8 문자 시작점을 찾는다.
    // 0x80~0xBF 범위의 바이트는 멀티바이트 문자의 연속 바이트이므로 건너뛴다.
    int end = maxBytes;
    while (end > 0 && (bytes[end] & 0xC0) == 0x80) {
      end--;
    }

    return new String(bytes, 0, end, java.nio.charset.StandardCharsets.UTF_8);
  }

  /**
   * 중첩 값(Map/List)을 JSON 문자열로 바꿔 잎 값 비밀번호를 가린 뒤 500자로 자른다(가리기 전에 자르면 경계의 비밀번호 조각이 남을 수 있다). 원본
   * 모드({@link #rawCell})와 매핑 모드가 함께 쓴다 — 두 호출처가 Map/List 인지 먼저 확인한다.
   */
  private static Object nestedCell(AuthQueryMasker.SentSecrets secret, Object value) {
    String text;
    try {
      text = RAW_MAPPER.writeValueAsString(value);
    } catch (JacksonException e) {
      // 파싱된 JSON 값이라 사실상 일어나지 않는다 — 그래도 미리보기가 죽지 않게 문자열로 대신한다.
      text = value.toString();
    }
    return truncateChars(secret.maskPasswordInMaskedBody(text));
  }

  /**
   * 스칼라 값(문자열·숫자·불리언) 전체가 Basic 비밀번호와 같은지 — 숫자는 지수 표기 없는 글(plainNumberText)로도 본다(1.23456789E7 로 바뀐
   * 12345678.9). 매핑 모드 칸 가림에 쓴다(WD-1008).
   */
  private static boolean isWholePassword(AuthQueryMasker.SentSecrets secret, Object value) {
    if (!(value instanceof String || value instanceof Number || value instanceof Boolean)) {
      return false;
    }
    // maskScalar 는 비밀번호가 아니면 받은 값을 그대로 돌려준다 — 같은 참조가 아니면 가린 것이다.
    if (secret.maskScalar(value) != value) return true;
    if (!(value instanceof Number)) return false;
    String plain = plainNumberText(value);
    return secret.maskScalar(plain) != plain;
  }

  /**
   * 원본 모드 셀 하나를 안전하게 만든다 — 중첩 값(Map/List)은 JSON 문자열로 바꿔 잎 값 비밀번호를 가린 뒤 자르고(가리기 전에 자르면 경계의 비밀번호 조각이
   * 남을 수 있다), 문자열·숫자·불리언은 값 전체 일치 비밀번호를 가리며, null 은 그대로 둔다.
   *
   * <p>문자열 칸은 같은 화면의 원문(rawJson)과 같게 글 속에 든 비밀번호까지 가린다 — 요청 본문·URL 을 문자열로 되돌려 주는 API(예: 에코)에서 매핑 없이
   * 모든 칸이 보이는 원본 모드가 비밀번호를 흘리지 않게. 짧은 비밀번호는 칸 전체가 가려질 수 있지만 미리보기 표시라 안전 쪽을 택한다(매핑 모드 결과 행은 WD-681
   * 대로 전체 일치만).
   */
  private static Object rawCell(AuthQueryMasker.SentSecrets secret, Object value) {
    if (value instanceof Map<?, ?> || value instanceof List<?>) return nestedCell(secret, value);
    if (value instanceof Number || value instanceof Boolean) {
      // 숫자·불리언도 문자열 형태로 보고 글 속 비밀번호 규칙을 똑같이 쓴다(91234567 속 123456 도 가림). 가릴 게 없으면 원래 값(숫자 유지)이되,
      // 500자를 넘는 거대한 숫자는 잘린 문자열로 바꾼다(rawJson 상한 우회 방지).
      // 값 전체가 비밀번호면 maskScalar 가 먼저 「****」 로 바꾼다.
      if (secret.maskScalar(value) instanceof String whole) return whole;
      String text = plainNumberText(value);
      String maskedText = secret.maskPasswordInMaskedBody(text);
      if (!maskedText.equals(text)) return truncateChars(maskedText);
      return text.length() > MAX_RAW_CELL_CHARS ? truncateChars(text) : value;
    }
    Object masked = secret.maskScalar(value);
    return masked instanceof String str
        ? truncateChars(secret.maskPasswordInMaskedBody(str))
        : masked;
  }

  /**
   * 숫자·불리언을 가림·자르기용 평문 문자열로 만든다 — Double·Float 는 지수 표기(1.23456789E7)가 아닌 평문(12345678.9)으로 바꿔 원래 자리
   * 숫자에 든 비밀번호를 가린다. 무한·NaN 은 평문이 없어 기존 문자열 그대로 둔다.
   */
  private static String plainNumberText(Object value) {
    if (value instanceof Double d && Double.isFinite(d)) {
      return new BigDecimal(Double.toString(d)).toPlainString();
    }
    if (value instanceof Float f && Float.isFinite(f)) {
      return new BigDecimal(Float.toString(f)).toPlainString();
    }
    if (value instanceof BigDecimal bd) {
      // 지수가 아주 큰 수(1E+100000000·1E-100000000)는 toPlainString 이 1억 자를 만든다 — 호출부는 500자로 자르므로 앞부분과 같은
      // 글만
      // 만든다(WD-1008 simplify — DECIMAL 변환 칸·원본 값이 모두 여기를 지난다).
      if (bd.scale() < -MAX_RAW_CELL_CHARS) {
        return bd.unscaledValue().toString() + "0".repeat(MAX_RAW_CELL_CHARS);
      }
      if (bd.scale() > MAX_RAW_CELL_CHARS + bd.precision()) {
        return (bd.signum() < 0 ? "-0." : "0.") + "0".repeat(MAX_RAW_CELL_CHARS);
      }
      return bd.toPlainString();
    }
    return String.valueOf(value);
  }

  /** 원본 모드 문자열 칸을 {@link #MAX_RAW_CELL_CHARS} 자로 자른다 — 넘으면 앞 글자 + "…". 서로게이트 쌍은 쪼개지 않는다. */
  private static String truncateChars(String s) {
    if (s == null || s.length() <= MAX_RAW_CELL_CHARS) return s;
    int end = MAX_RAW_CELL_CHARS;
    if (Character.isHighSurrogate(s.charAt(end - 1))) end--;
    return s.substring(0, end) + "…";
  }
}
