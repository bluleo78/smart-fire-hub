package com.smartfirehub.ai.service;

import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AppJsonWebClients;
import java.io.IOException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.reactive.ReactorClientHttpConnector;
import org.springframework.http.codec.ServerSentEvent;
import org.springframework.stereotype.Service;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.netty.http.client.HttpClient;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
@Slf4j
public class AiAgentProxyService {

  private static final Duration TIMEOUT = Duration.ofMinutes(5);

  /** WD-1876: 상태 조회의 블록 제한 — 웹이 5초마다 다시 묻는 가벼운 조회라 오래 붙들지 않는다. */
  private static final Duration STATUS_TIMEOUT = Duration.ofSeconds(5);

  /** WD-57: 같은 세션의 이전 응답이 아직 처리 중이라 ai-agent 가 새 요청을 거절했음을 웹에 알리는 오류 코드. */
  private static final String SESSION_BUSY_CODE = "session_busy";

  private static final String SESSION_BUSY_MESSAGE = "이전 응답을 처리 중입니다. 잠시 후 다시 시도해 주세요.";

  /**
   * ai-agent 가 요청을 거절했고 그 사유를 사용자에게 보여 줄 수 있음을 나타낸다 — 409 같은 세션 실행 중(WD-57, {@code
   * code=session_busy})과 413 본문 한도 초과(WD-631, {@link #agentErrorFor}). 웹 채팅은 이 예외를 연결 실패가 아니라 처리된
   * 거절로 보고 {@code code}·{@code userMessage} 를 담은 오류 이벤트를 보낸 뒤 정상 종료한다.
   *
   * <p>{@link #getMessage()} 는 진단용 문구(로그·Slack 배치 경로용)로, 사용자 문구와 분리한다.
   */
  static final class AgentRejectedException extends RuntimeException {
    /** 웹이 분기에 쓰는 오류 코드 — 없으면 null */
    private final String code;

    private final String userMessage;

    AgentRejectedException(String diagnostic, String code, String userMessage) {
      super(diagnostic);
      this.code = code;
      this.userMessage = userMessage;
    }

    /** 웹이 분기에 쓰는 오류 코드(예: session_busy). 없으면 null. */
    String code() {
      return code;
    }

    /** 사용자에게 그대로 보여 줄 수 있는 거절 문구. */
    String userMessage() {
      return userMessage;
    }
  }

  private final WebClient webClient;
  private final ObjectMapper objectMapper;
  private final AiChatRequestBuilder chatRequestBuilder;

  @Value("${agent.internal-token}")
  private String internalToken;

  public AiAgentProxyService(
      @Value("${agent.url}") String agentUrl,
      ObjectMapper objectMapper,
      AiChatRequestBuilder chatRequestBuilder) {
    HttpClient httpClient =
        HttpClient.create().responseTimeout(Duration.ofMinutes(5)).keepAlive(true);
    this.webClient =
        AppJsonWebClients.webClientBuilder()
            .baseUrl(agentUrl)
            .clientConnector(new ReactorClientHttpConnector(httpClient))
            .codecs(configurer -> configurer.defaultCodecs().maxInMemorySize(10 * 1024 * 1024))
            .build();
    this.objectMapper = objectMapper;
    this.chatRequestBuilder = chatRequestBuilder;
  }

  /**
   * OAuth 토큰을 ai-agent 에 검증시킨다.
   *
   * <p><b>토큰은 호출부가 넘긴다 — 여기서 다시 해석하지 않는다.</b> 예전에는 이 메서드가 {@code aiCredentialService.resolve()} 를
   * 스스로 한 번 더 불러 유형별로 토큰을 골랐는데, 유일한 호출부인 {@code AiController.getAuthStatus} 가 <b>이미 같은 {@code
   * resolve()} 로 판정해 그 값을 손에 쥔 채</b> 이 메서드를 불렀다 — 요청 1건당 설정 SELECT + AES-GCM 복호화가 정확히 두 번 돌았다. 어느
   * 유형에서 무엇이 토큰인지(그리고 어떤 유형이 이 경로 자체를 타면 안 되는지)를 정하는 것은 그 컨트롤러의 exhaustive switch 의 책임이다 — 그 switch
   * 는 {@code AiCredential} 에 변형이 늘면 컴파일 오류로 막히고, {@code AiCredentialSwitchGuardTest} 가 {@code
   * default} 탈출구까지 소스 텍스트로 금지한다.
   *
   * @param oauthToken 호출부가 자격증명에서 꺼낸 OAuth 토큰. 비어 있으면(빈/공백) ai-agent 를 부르지 않고 즉시 {@code invalid} 를
   *     돌려준다 — "미설정"을 네트워크 왕복 없이 답한다.
   */
  public String verifyCliToken(String oauthToken) {
    if (oauthToken.isBlank()) {
      return "{\"valid\":false}";
    }
    // JSON 인젝션 방지: 문자열 연결이 아닌 ObjectMapper로 안전하게 직렬화한다.
    // 백슬래시(\\), 따옴표("), 줄바꿈(\n), 탭(\t) 등 모든 JSON 특수문자가 자동 이스케이프된다.
    String body = serializeBody(Map.of("token", oauthToken));
    return webClient
        .post()
        .uri("/agent/cli-auth/verify")
        .header("Authorization", "Internal " + internalToken)
        .contentType(MediaType.APPLICATION_JSON)
        .bodyValue(body)
        .retrieve()
        .bodyToMono(String.class)
        .block(Duration.ofSeconds(40));
  }

  /**
   * Anthropic API 키를 ai-agent 에 검증시킨다.
   *
   * <p><b>키는 호출부가 넘긴다</b>(위 {@link #verifyCliToken(String)} 와 같은 이유 — 요청당 {@code resolve()} 가 두 번
   * 돌던 것을 한 번으로 줄인다). <b>어떤 유형의 키를 여기로 보낼지는 호출부 switch 가 정한다</b> — 특히 {@code Opencode.apiKey} 는
   * OpenAI 호환 키라 이 엔드포인트(Anthropic 키 검증)로 보내면 안 되고, {@code AiController.getAuthStatus} 의 switch 가
   * opencode 를 이 경로가 아니라 "해당 없음" 응답으로 보낸다.
   *
   * @param apiKey 호출부가 자격증명에서 꺼낸 Anthropic API 키. 비어 있으면 ai-agent 를 부르지 않고 즉시 {@code invalid} 를
   *     돌려준다.
   */
  public String verifyApiKey(String apiKey) {
    if (apiKey.isBlank()) {
      return "{\"valid\":false}";
    }
    // JSON 인젝션 방지: 문자열 연결이 아닌 ObjectMapper로 안전하게 직렬화한다.
    String body = serializeBody(Map.of("apiKey", apiKey));
    return webClient
        .post()
        .uri("/agent/api-key/verify")
        .header("Authorization", "Internal " + internalToken)
        .contentType(MediaType.APPLICATION_JSON)
        .bodyValue(body)
        .retrieve()
        .bodyToMono(String.class)
        .block(Duration.ofSeconds(40));
  }

  /**
   * Map을 JSON 문자열로 직렬화한다. ObjectMapper는 모든 JSON 특수문자를 안전하게 이스케이프하므로 토큰/API키에 따옴표·백슬래시·제어문자가 포함되어도
   * JSON 구조가 깨지지 않는다.
   */
  private String serializeBody(Map<String, ?> payload) {
    try {
      return objectMapper.writeValueAsString(payload);
    } catch (JacksonException e) {
      // Map 직렬화는 실패할 수 없으므로 발생 시 즉시 런타임 예외로 노출
      throw new IllegalStateException("Failed to serialize verification body", e);
    }
  }

  /**
   * ai-agent 의 세션 트랜스크립트를 가져온다.
   *
   * <p>테넌트를 쿼리 파라미터로 실어 보낸다 — ai-agent 는 트랜스크립트를 테넌트별 디렉터리에 저장하므로 어느 테넌트의 것을 읽을지 알아야 하고, 동시에 세션 귀속
   * 표식과 대조하는 심층방어 게이트의 입력이 된다. 1차 소유권 검증은 호출 전에 {@code verifySessionOwnership} 이 이미 수행한다({@code
   * AiController.getSessionMessages}).
   */
  public String getSessionHistory(String sessionId) {
    long tenantId = TenantContext.require("AI 세션 이력 조회");
    return webClient
        .get()
        .uri(
            uriBuilder ->
                uriBuilder
                    .path("/agent/history/{sessionId}")
                    .queryParam("tenantId", tenantId)
                    .build(sessionId))
        .header("Authorization", "Internal " + internalToken)
        .retrieve()
        .bodyToMono(String.class)
        .block(TIMEOUT);
  }

  /**
   * ai-agent {@code POST /agent/chat} 의 SSE 이벤트 스트림. 웹 채팅(아래 {@link #streamChat})은 이벤트를 브라우저로 중계하고,
   * Slack 인바운드({@link AiAgentBatchClient})는 done 까지 접는다 — 호출 규약(경로·내부 인증·비 2xx 처리)을 두 곳에 따로 두지 않으려고
   * 여기 하나로 둔다.
   *
   * @param requestBody {@link AiChatRequestBuilder#prepare} 가 만든 바디
   */
  Flux<ServerSentEvent<String>> chatEvents(Map<String, Object> requestBody) {
    return webClient
        .post()
        .uri("/agent/chat")
        .header("Authorization", "Internal " + internalToken)
        .contentType(MediaType.APPLICATION_JSON)
        .bodyValue(requestBody)
        .accept(MediaType.TEXT_EVENT_STREAM)
        .exchangeToFlux(
            response -> {
              if (response.statusCode().value() == 409) {
                return response
                    .releaseBody()
                    .thenMany(
                        Flux.error(
                            new AgentRejectedException(
                                "Agent session busy", SESSION_BUSY_CODE, SESSION_BUSY_MESSAGE)));
              }
              if (!response.statusCode().is2xxSuccessful()) {
                return response
                    .bodyToMono(String.class)
                    .defaultIfEmpty("")
                    .flatMapMany(body -> Flux.error(agentErrorFor(response.statusCode(), body)));
              }
              return response.bodyToFlux(
                  new ParameterizedTypeReference<ServerSentEvent<String>>() {});
            })
        .timeout(TIMEOUT);
  }

  /**
   * WD-631: ai-agent 비 2xx 응답을 예외로 바꾼다. <b>413(본문 한도 초과)</b>이고 본문이 JSON 객체이며 {@code error} 가 비어 있지
   * 않은 문자열이면 그 문구(ai-agent error-handler 의 한국어 안내, 예: 「요청 본문이 너무 큽니다(최대 2MB).」)를 사용자 문구로 담은 {@link
   * AgentRejectedException}, 아니면 예전처럼 진단 문구만 담은 일반 예외다.
   *
   * <p>413 만 통과시키는 이유: 그 밖의 4xx 는 api↔ai-agent 내부 계약 오류("tenantId is required…" 같은 영어 개발자 문구)라 사용자가
   * 고칠 수 있는 안내가 아니고 서버 버그 신호이므로 예전처럼 오류 로그 + "Agent connection failed" 로 둔다. 401/403(내부 토큰 설정)·5xx
   * 도 같다. HTML 프록시 오류·빈 본문·깨진 JSON 처럼 해석할 수 없는 본문도 사용자 문구로 추측해 내보내지 않는다.
   */
  private RuntimeException agentErrorFor(HttpStatusCode status, String body) {
    String diagnostic = "Agent error: " + status + " " + body;
    if (status.value() != 413) {
      return new RuntimeException(diagnostic);
    }
    try {
      JsonNode node = objectMapper.readTree(body);
      JsonNode error = node == null ? null : node.get("error");
      String message = error != null && error.isString() ? error.asString() : "";
      if (!message.isBlank()) {
        return new AgentRejectedException(diagnostic, null, message);
      }
    } catch (JacksonException ignored) {
      // JSON 이 아니면 사람이 읽는 문구가 없는 것으로 본다
    }
    return new RuntimeException(diagnostic);
  }

  /**
   * WD-57: 진행 중인 채팅 실행을 취소한다(사용자가 "응답 중단"을 누름). ai-agent 가 실행의 abort 신호를 당겨 자식 프로세스를 끝내고 그때까지의 기록을
   * 저장한다.
   *
   * <p>테넌트·사용자를 함께 실어 ai-agent 가 실행 주인과 대조하게 한다. 진행 중 실행이 없으면(404 — 이미 끝났거나 아직 시작 전) 할 일이 없으므로 조용히
   * 끝낸다(멱등).
   *
   * <p>WD-1876: 그 밖의 실패(연결 거부·5xx·2초 초과)는 {@link ExternalServiceException}(502)으로 올린다. 삼키면 이어 보던 화면이
   * 서버는 도는데 중단된 것으로 보인다. 받는 중의 「중단」은 웹이 실패를 무시하므로 달라지지 않는다.
   */
  public void cancelChat(String sessionId, Long userId) {
    long tenantId = TenantContext.require("AI 챗 취소");
    try {
      webClient
          .post()
          .uri("/agent/chat/{sessionId}/cancel", sessionId)
          .header("Authorization", "Internal " + internalToken)
          .contentType(MediaType.APPLICATION_JSON)
          .bodyValue(Map.of("tenantId", tenantId, "userId", userId))
          .retrieve()
          .onStatus(
              status -> status.value() == 404,
              response -> response.releaseBody().then(Mono.empty()))
          .toBodilessEntity()
          .block(Duration.ofSeconds(2));
    } catch (RuntimeException e) {
      log.warn("[AI Chat] 세션 {} 실행 취소 실패: {}", sessionId, e.getMessage());
      throw new ExternalServiceException("AI 작업을 중단하지 못했습니다.", e);
    }
  }

  /**
   * WD-1876: 채팅 실행의 상태(진행 중·끝난 결과)를 ai-agent 에서 가져온다. 브라우저 연결이 끊겨도 서버 작업은 계속되므로 웹이 이 값으로 결과를 이어 본다.
   * JSON 은 해석하지 않고 그대로 넘긴다 — 계약은 웹과 ai-agent 사이의 것이다.
   *
   * <p>테넌트·사용자를 함께 실어 ai-agent 가 실행 주인과 대조하게 한다(남의 실행은 unknown).
   *
   * <p>실패(연결 거부·5xx·5초 초과)는 모두 {@link ExternalServiceException}(502)으로 올린다. 웹은 5xx 면 계속 묻고 그 밖의 4xx
   * 면 조회를 끝내는데, 블록 제한 예외(IllegalStateException)를 그대로 두면 409 가 되어 ai-agent 가 잠깐 느릴 뿐인 작업을 「확인 불가」로
   * 끝내 버린다.
   */
  public String getChatStatus(String sessionId, Long userId) {
    long tenantId = TenantContext.require("AI 챗 상태 조회");
    try {
      return webClient
          .get()
          .uri(
              uriBuilder ->
                  uriBuilder
                      .path("/agent/chat/{sessionId}/status")
                      .queryParam("tenantId", tenantId)
                      .queryParam("userId", userId)
                      .build(sessionId))
          .header("Authorization", "Internal " + internalToken)
          .retrieve()
          .bodyToMono(String.class)
          .block(STATUS_TIMEOUT);
    } catch (RuntimeException e) {
      log.warn("[AI Chat] 세션 {} 상태 조회 실패: {}", sessionId, e.getMessage());
      throw new ExternalServiceException("AI 작업 상태를 확인하지 못했습니다.", e);
    }
  }

  public void streamChat(
      SseEmitter emitter,
      String message,
      String sessionId,
      List<Long> fileIds,
      Long userId,
      String navigationContext,
      String screenContext) {
    emitter.onError(e -> log.error("[AI Chat] SseEmitter error", e));

    // 실행 테넌트를 여기서 확정한다 — 이 메서드는 아직 요청 스레드이므로 컨텍스트가 살아 있고,
    // 아래 Flux 구독은 다른 스레드로 넘어가므로 그때 읽으면 이미 비어 있다. ai-agent 는 이 값으로
    // 워크스페이스·트랜스크립트 경로를 테넌트별로 가른다(경로 스코핑 전용 — MCP 도구가 되돌아올 때의
    // 테넌트는 API 가 멤버십에서 다시 파생한다).
    long tenantId = TenantContext.require("AI 챗 프록시");

    // 바디 조립(자격증명 해석·동작 키 기본값)은 Slack 인바운드와 공유한다(AiChatRequestBuilder,
    // 이슈 #709). resolve() 는 Flux 구독 전, 이 메서드가 아직 요청 스레드에서 동기 실행되는 동안
    // 돈다 — 알 수 없는 agentType 이면 UnknownAgentTypeException 이 AiController.chat() 까지
    // 전파돼 500 이 된다(fail-closed). 구독 콜백 안에서 불렀다면 리액터 에러 경로로 흘러 원인
    // 불명의 조용한 실패가 됐을 것이다 — 6b1c6383 과 같은 모양의 회귀를 만들지 않으려면 이 위치가
    // 중요하다.
    AiChatRequestBuilder.Prepared prepared =
        chatRequestBuilder.prepare(tenantId, userId, sessionId, message);
    if (prepared.problem() != null) {
      // 채팅은 예외가 아니라 SSE 이벤트로 오류를 내보내야 하므로 requireModelUsable 대신 문구만
      // 가져다 쓴다(분류·프로액티브는 같은 문구를 예외로 던진다).
      sendErrorAndComplete(emitter, Map.of("type", "error", "message", prepared.problem()));
      return;
    }

    Map<String, Object> requestBody = prepared.body();
    if (fileIds != null && !fileIds.isEmpty()) {
      requestBody.put("fileIds", fileIds);
    }
    if (navigationContext != null && !navigationContext.isEmpty()) {
      requestBody.put("navigationContext", navigationContext);
    }
    if (screenContext != null && !screenContext.isEmpty()) {
      requestBody.put("screenContext", screenContext);
    }

    // Send initial event to flush response headers and prevent proxy buffering
    try {
      emitter.send(SseEmitter.event().comment("connected"));
    } catch (IOException e) {
      log.error("[AI Chat] Failed to send initial event", e);
      return;
    }

    Flux<ServerSentEvent<String>> eventStream = chatEvents(requestBody);

    final boolean[] completed = {false};
    // WD-1876: init 을 브라우저에 넘긴 뒤에는 웹이 대화를 알고 있어, 연결이 끊겨도 상태 조회로 이어 볼 수 있다
    final boolean[] initRelayed = {false};

    eventStream.subscribe(
        sse -> {
          try {
            String data = sse.data();
            if (data == null || data.isEmpty()) return;

            JsonNode node = objectMapper.readTree(data);
            // Jackson 3(WD-793): asString("") 은 객체·배열 값에서도 예외 없이 "" 를 준다(예전 asText() 와 같다).
            String type = node.has("type") ? node.get("type").asString("") : "";

            // Pass through events from firehub-ai to frontend as-is
            // firehub-ai format matches frontend expectations:
            // init, text, tool_use, tool_result, turn, compaction, ping, done, error
            switch (type) {
              case "init", "text", "tool_use", "tool_result", "turn", "ping", "compaction" -> {
                emitter.send(SseEmitter.event().data(data));
                if ("init".equals(type)) {
                  initRelayed[0] = true;
                }
              }
              case "done" -> {
                completed[0] = true;
                emitter.send(SseEmitter.event().data(data));
                emitter.complete();
              }
              case "error" -> {
                completed[0] = true;
                String rawMsg = node.has("message") ? node.get("message").asString("") : "";
                String errorMsg =
                    (rawMsg == null || rawMsg.isBlank())
                        ? "AI agent processing error (max turns exceeded, etc.)"
                        : rawMsg;
                log.error("[AI Chat] Agent error: {}", errorMsg);
                emitter.send(SseEmitter.event().data(data));
                emitter.complete();
              }
            }
          } catch (IOException | JacksonException e) {
            // 전송 I/O 오류와 JSON 파싱 오류(Jackson 3 에서 비검사 JacksonException, WD-793)를 예전처럼 함께 처리한다.
            log.error("[AI Chat] SSE event processing error", e);
            try {
              emitter.completeWithError(e);
            } catch (Exception ignored) {
            }
          }
        },
        error -> {
          // 처리된 거절(409 같은 세션 실행 중 · 413 본문 한도) — SSE(200)가 이미 열려 있어 상태 코드를 그대로 줄 수 없으므로
          // 코드·문구를 담은 오류 이벤트로 전달하고 정상 종료한다. completeWithError 는 웹이 네트워크 오류로 오인한다.
          if (error instanceof AgentRejectedException rejected) {
            // 409 는 사용자가 연달아 보낸 정상 흐름이라 info, 413 같은 거절은 warn — 예전 로그 수준을 유지한다
            if (SESSION_BUSY_CODE.equals(rejected.code())) {
              log.info("[AI Chat] 세션 {} 이전 실행이 처리 중이라 요청이 거절됨", sessionId);
            } else {
              log.warn("[AI Chat] ai-agent 가 요청을 거절함: {}", rejected.getMessage());
            }
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("type", "error");
            if (rejected.code() != null) {
              payload.put("code", rejected.code());
            }
            payload.put("message", rejected.userMessage());
            sendErrorAndComplete(emitter, payload);
            return;
          }
          log.error("[AI Chat] Agent stream error: {}", error.getMessage());
          // WD-1876: init 뒤의 끊김(ai-agent 재시작)·무응답 제한은 작업 실패로 확정할 수 없다. error 이벤트 없이 닫으면
          // 웹이 끊김으로 보고 이어 본다.
          if (initRelayed[0]) {
            emitter.complete();
            return;
          }
          try {
            String payload =
                objectMapper.writeValueAsString(
                    Map.of(
                        "type",
                        "error",
                        "message",
                        "Agent connection failed: " + error.getMessage()));
            emitter.send(SseEmitter.event().data(payload));
            emitter.completeWithError(error);
          } catch (IOException | JacksonException ignored) {
          }
        },
        () -> {
          if (!completed[0]) {
            log.warn("[AI Chat] Abnormal stream completion");
          }
          emitter.complete();
        });
  }

  /** 오류 이벤트({@code {type:error,…}})를 보내고 스트림을 정상 종료한다. 이미 끊긴 연결로 보내다 난 IOException 은 무시한다. */
  private void sendErrorAndComplete(SseEmitter emitter, Map<String, ?> payload) {
    try {
      emitter.send(SseEmitter.event().data(objectMapper.writeValueAsString(payload)));
      emitter.complete();
    } catch (IOException | JacksonException ignored) {
    }
  }
}
