package com.smartfirehub.graphreview.service;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.security.DelegationHeaders;
import com.smartfirehub.global.security.InternalCallHeaders;
import com.smartfirehub.global.util.AppJsonWebClients;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeoutException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * 검수 승인 시 Neo4j 소유자인 ai-agent에 그래프 변경을 위임한다(역방향 통신 — 기존 Internal 인증 재사용). 실패는 예외로 전파해,
 * 호출자(ReviewItemService)가 이 예외 시 DB 상태를 갱신하지 않도록 함으로써 "실패 시 pending 유지"를 트랜잭션 없이 보장한다. 실패는 두 종류로
 * 나뉜다(#310): 사람이 고칠 거절(ai-agent 409 — 대상 노드 부재·온톨로지 위반·데이터셋 온톨로지 미연결(WD-807) 등) → {@link
 * IllegalStateException}(409 + 사유 노출), 그 외 장애 → {@link ExternalServiceException}(502).
 */
@Component
public class GraphMutationClient {
  private static final Logger log = LoggerFactory.getLogger(GraphMutationClient.class);
  private static final Duration TIMEOUT = Duration.ofSeconds(30);

  /** 목록 판정(check-targets) 호출의 시간 상한 — 목록 응답을 오래 붙잡지 않도록 짧게 둔다(WD-1695). */
  private static final Duration CHECK_TIMEOUT = Duration.ofSeconds(5);

  /** ai-agent 409 바디의 code — 승인 대상 노드가 그래프에 없음. */
  static final String TARGET_MISSING_CODE = "GRAPH_TARGET_MISSING";

  /** ai-agent 409 바디의 code — 지금 지식 모델이 허용하지 않아 적재할 수 없음(WD-1814). */
  static final String CONFORMANCE_CODE = "ONTOLOGY_CONFORMANCE";

  private final WebClient webClient;

  /** 409 응답 바디에서 사용자용 사유(message)를 뽑는 데만 쓴다. */
  // Jackson 3(WD-793): 예전 Jackson 2 new ObjectMapper() 와 같은 기본값(속성 정렬 안 함·원시 타입 null 허용 등)으로 만든다.
  private final ObjectMapper objectMapper = JsonMapper.builderWithJackson2Defaults().build();

  public GraphMutationClient(
      @Value("${agent.url}") String agentUrl,
      @Value("${agent.internal-token}") String internalToken) {
    this.webClient =
        AppJsonWebClients.webClientBuilder()
            .baseUrl(agentUrl)
            .defaultHeader("Authorization", "Internal " + internalToken)
            .build();
  }

  /**
   * ai-agent POST /agent/graph/merge-entities — 두 엔티티 노드를 Neo4j에서 동기 병합(동의어 승인).
   *
   * <p>datasetId는 ai-agent가 entityType 문자열→typeId 변환에 쓸 온톨로지를 고르는 데 필수다(#678, "기본 온톨로지" 폴백 제거).
   * null을 그대로 흘려보내면 ai-agent의 zod 스키마(z.number())가 400으로 거부하므로, 호출측(ReviewItemService)이 null이면 이
   * 메서드를 부르기 전에 막아야 한다.
   */
  public void mergeEntities(String entityType, String nameA, String nameB, Long datasetId) {
    Map<String, Object> body = new HashMap<>();
    body.put("entityType", entityType);
    body.put("nameA", nameA);
    body.put("nameB", nameB);
    body.put("datasetId", datasetId);
    postJson("/agent/graph/merge-entities", body, "엔티티 병합");
  }

  /**
   * ai-agent POST /agent/graph/set-property — 엔티티 노드 속성값을 정정 write(속성 정규화 승인).
   *
   * <p>datasetId는 다른 세 메서드와 같은 이유로 필수지만 쓰임이 다르다: 여기서는 typeId 변환이 아니라 <b>write 스코프</b>다. entityKey는
   * 추측 가능한 문자열이고 Neo4j는 전 테넌트 공유 DB라, datasetId로 해소한 온톨로지 술어가 없으면 남의 그래프 노드를 덮어쓸 수 있다.
   */
  public void setProperty(
      String entityKey, String propertyName, String dataType, String value, Long datasetId) {
    Map<String, Object> body = new HashMap<>();
    body.put("entityKey", entityKey);
    body.put("propertyName", propertyName);
    body.put("dataType", dataType);
    body.put("value", value);
    body.put("datasetId", datasetId);
    postJson("/agent/graph/set-property", body, "엔티티 속성 갱신");
  }

  /** check-targets 요청 한 건 — ref 는 호출자가 결과를 되짚는 열쇠(검수 항목 id). */
  public record TargetCheckRequest(
      String ref,
      long datasetId,
      List<String> keys,
      List<TypedName> typedNames,
      // ai-agent 는 명시적 null 을 400 으로 거부해 묶음 전체의 판정이 사라진다 — 없으면 칸을 뺀다(WD-1797).
      @JsonInclude(JsonInclude.Include.NON_NULL) RelationCheck relation) {
    /** 관계를 싣지 않는 요청. */
    public TargetCheckRequest(
        String ref, long datasetId, List<String> keys, List<TypedName> typedNames) {
      this(ref, datasetId, keys, typedNames, null);
    }
  }

  /** 타입 이름 + 노드 이름 — ai-agent 가 온톨로지로 key 를 만들어 확인한다. */
  public record TypedName(String entityType, String name) {}

  /** 승인하면 적재할 관계 — 지금 지식 모델이 (주어 타입, 관계, 목적어 타입) 조합을 허용하는지 ai-agent 가 확인한다(WD-1797). */
  public record RelationCheck(String subjectKey, String relType, String objectKey) {}

  /** 지식 모델이 허용하지 않는 조합의 두 끝 타입 이름 — 사유 문구에 쓴다(WD-1797). */
  public record DisallowedRelation(String subjectType, String objectType) {}

  /**
   * check-targets 결과 한 건 — 없는 key·이름·타입 이름, 허용되지 않는 관계 조합(허용되거나 옛 ai-agent 면 null). 판정 못 한 item 은
   * 결과에 없다. collapsedKeys 는 관계의 두 key 가 검수 병합으로 한 노드에 모였는지다(WD-1913, 옛 ai-agent 면 false).
   */
  public record TargetCheckResult(
      String ref,
      List<String> missingKeys,
      List<String> missingNames,
      List<String> missingTypes,
      DisallowedRelation disallowedRelation,
      boolean collapsedKeys) {
    /** 병합으로 모이지 않은 결과. */
    public TargetCheckResult(
        String ref,
        List<String> missingKeys,
        List<String> missingNames,
        List<String> missingTypes,
        DisallowedRelation disallowedRelation) {
      this(ref, missingKeys, missingNames, missingTypes, disallowedRelation, false);
    }
  }

  /**
   * ai-agent POST /agent/graph/check-targets — 검수 항목이 가리키는 그래프 노드가 지금 있는지 일괄 확인한다(WD-1695, 읽기 전용).
   * 시간 상한 5초, 실패(연결·시간 초과·5xx)는 예외로 올린다 — 호출자가 판정만 건너뛴다.
   */
  public List<TargetCheckResult> checkTargets(List<TargetCheckRequest> items) {
    String raw =
        exchange(
            "/agent/graph/check-targets",
            Map.of("items", items),
            "처리 불가 판정",
            DelegationHeaders.require("처리 불가 판정"),
            CHECK_TIMEOUT);
    try {
      JsonNode results =
          objectMapper.readTree(raw == null || raw.isBlank() ? "{}" : raw).path("results");
      List<TargetCheckResult> out = new java.util.ArrayList<>();
      for (JsonNode r : results) {
        out.add(
            new TargetCheckResult(
                r.path("ref").asString(""),
                strings(r.path("missingKeys")),
                strings(r.path("missingNames")),
                strings(r.path("missingTypes")),
                disallowedRelation(r.path("disallowedRelation")),
                // 칸은 참일 때만 온다 — 없으면(옛 ai-agent 포함) false (WD-1913).
                r.path("collapsedKeys").asBoolean(false)));
      }
      return out;
    } catch (Exception e) {
      throw new ExternalServiceException("AI 그래프 서비스의 판정 응답을 읽지 못했습니다.", e);
    }
  }

  /**
   * 판정 응답의 문자열 배열(missingKeys 등)을 자바 목록으로 옮긴다. 칸이 없거나 배열이 아니면 빈 목록 — 옛 ai-agent 가 칸을 빼고 보내도 「없는 것
   * 없음」으로 읽혀 판정이 깨지지 않게 한다. 문자열이 아닌 원소는 빈 문자열로 둔다(뒤의 판정에서 어떤 키와도 맞지 않는다).
   */
  private static List<String> strings(JsonNode arr) {
    List<String> out = new java.util.ArrayList<>();
    for (JsonNode n : arr) out.add(n.asString(""));
    return out;
  }

  /** 판정 응답의 disallowedRelation — 칸이 없으면(허용됨·옛 ai-agent) null. */
  private static DisallowedRelation disallowedRelation(JsonNode node) {
    if (!node.isObject()) return null;
    return new DisallowedRelation(
        node.path("subjectType").asString(""), node.path("objectType").asString(""));
  }

  /**
   * add-entity 요청의 보류 관계 참조. relationId 는 relType 을 관계 id 로 찾은 때만 있다 — 그 사이 이름이 또 바뀌면 ai-agent 가
   * 409 로 거절한다(WD-1922).
   */
  public record RelationRef(String relType, String direction, String otherKey, Long relationId) {}

  /**
   * ai-agent POST /agent/graph/add-entity — 승인된 저신뢰 엔티티를 Neo4j에 적재(as-extracted 타입/이름). datasetId는
   * mergeEntities와 동일한 이유로 필수다(#678) — 호출측이 null이면 부르기 전에 막아야 한다.
   *
   * <p>resolvedPropertyIds 는 properties 중 속성 id 로 지금 이름을 찾은 것(이름 → id)이다 — 그 사이 이름이 또 바뀌면 ai-agent
   * 가 409 로 거절한다(WD-1922). 비면 싣지 않는다.
   *
   * <p>같은 key 의 기존 노드로 합쳐졌으면 그 노드의 이름을, 새로 적재됐으면 null 을 돌려준다(WD-1668). 응답 바디가 없거나(구버전 204) 읽을 수 없어도
   * 적재는 성공한 쓰기이므로 null 로 처리한다 — 검수자 안내만 못 띄울 뿐 승인을 실패시키지 않는다.
   */
  public String addEntity(
      String entityType,
      String name,
      JsonNode properties,
      List<Long> sourceChunkIds,
      List<RelationRef> relations,
      Long datasetId,
      Map<String, Long> resolvedPropertyIds) {
    Map<String, Object> body = new HashMap<>();
    body.put("entityType", entityType);
    body.put("name", name);
    if (properties != null && !properties.isNull()) body.put("properties", properties);
    body.put("sourceChunkIds", sourceChunkIds == null ? List.of() : sourceChunkIds);
    body.put(
        "relations",
        relations == null
            ? List.of()
            : relations.stream().map(GraphMutationClient::relationBody).toList());
    body.put("datasetId", datasetId);
    if (!resolvedPropertyIds.isEmpty()) body.put("resolvedPropertyIds", resolvedPropertyIds);
    return readMergedIntoName(postJsonForBody("/agent/graph/add-entity", body, "엔티티 적재"));
  }

  /** 보류 관계 하나의 요청 바디 — relationId 는 있을 때만 싣는다. */
  private static Map<String, Object> relationBody(RelationRef r) {
    Map<String, Object> body = new HashMap<>();
    body.put("relType", r.relType());
    body.put("direction", r.direction());
    body.put("otherKey", r.otherKey());
    if (r.relationId() != null) body.put("relationId", r.relationId());
    return body;
  }

  /**
   * add-entity 응답의 mergedIntoName 을 읽는다(WD-1668). 텍스트 노드가 아니면(null·필드 없음·바디 없음) null, 파싱 실패는 경고 로그
   * 후 null — 적재는 이미 성공했으므로 승인 흐름을 막지 않는다.
   */
  private String readMergedIntoName(String rawBody) {
    if (rawBody == null || rawBody.isBlank()) return null;
    try {
      JsonNode merged = objectMapper.readTree(rawBody).get("mergedIntoName");
      return merged != null && merged.isString() ? merged.asString() : null;
    } catch (Exception e) {
      log.warn("[graph-mutation] add-entity 응답 바디를 읽지 못했다 — mergedIntoName 모름(null)으로 처리한다", e);
      return null;
    }
  }

  /**
   * ai-agent POST /agent/graph/add-relation — 승인된 저신뢰 관계를 Neo4j에 적재(양 끝점 존재 시 MERGE). datasetId는
   * mergeEntities와 동일한 이유로 필수다(#678) — 호출측이 null이면 부르기 전에 막아야 한다.
   */
  public void addRelation(
      String subjectKey,
      String relType,
      String objectKey,
      List<Long> sourceChunkIds,
      Long datasetId) {
    Map<String, Object> body = new HashMap<>();
    body.put("subjectKey", subjectKey);
    body.put("relType", relType);
    body.put("objectKey", objectKey);
    body.put("sourceChunkIds", sourceChunkIds == null ? List.of() : sourceChunkIds);
    body.put("datasetId", datasetId);
    postJson("/agent/graph/add-relation", body, "관계 적재");
  }

  /**
   * 임의 JSON 바디 POST.
   *
   * <p>ai-agent가 409를 주면 "지금 이 요청 그대로는 그래프에 반영할 수 없음"이라는 거절이다 — 대상 노드 부재(#310), 온톨로지
   * 위반(#319·WD-429), 데이터셋 온톨로지 미연결(WD-807) 등. 이때는 장애(502)가 아니라 사용자에게 사유를 그대로 보여줘야 하므로, 응답 바디의
   * message를 담은 {@link IllegalStateException}으로 바꿔 던진다(GlobalExceptionHandler가 409 + 해당 메시지로 응답).
   * 대상 부재·온톨로지 위반은 code 로 하위 타입을 나눠, 승인 경로가 목록 판정의 사유로 바꿀 수 있게 한다(WD-1695·WD-1814). 그 외 실패는 {@link
   * ExternalServiceException}(502). 어느 쪽이든 예외가 나가면 호출자(ReviewItemService)는 status를 갱신하지 않아 항목이
   * pending으로 남는다.
   *
   * <p>409 사유 추출은 {@code onStatus} 훅에서 바디를 명시적으로 읽는다 — {@code toBodilessEntity()}가 바디를 버리는 경로에 기대면
   * 사유가 조용히 사라져 일반 실패 문구로 퇴화할 수 있다.
   */
  private void postJson(String uri, Object body, String opLabel) {
    // 원격 호출 전에 대행 주체를 확정한다 — 없으면 원격이 400 으로 거부할 것이 확정이므로,
    // 사유가 남는 쪽(여기)에서 끊는다.
    exchange(uri, body, opLabel, DelegationHeaders.require(opLabel));
  }

  /** postJson 과 같은 오류 처리로 호출하고 응답 바디 문자열을 돌려준다(add-entity 의 mergedIntoName 을 읽는 호출용, WD-1668). */
  private String postJsonForBody(String uri, Object body, String opLabel) {
    return exchange(uri, body, opLabel, DelegationHeaders.require(opLabel));
  }

  /**
   * ai-agent POST /agent/graph/sync-type-nodes — 엔티티 타입의 Neo4j 노드를 현재 DB 상태에 맞춘다(WD-1670, 멱등).
   *
   * <p>백그라운드 워커가 부르므로 요청 컨텍스트(SecurityContext·TenantContext)가 없다 — {@link
   * DelegationHeaders#require} 를 쓰지 않고, 작업 행에 저장된 사용자·테넌트를 인자로 받아 대행 헤더({@link
   * InternalCallHeaders})를 직접 싣는다.
   *
   * <p>2xx 가 아니면 모두 다른 호출과 같이 예외로 전파한다(409 → {@link IllegalStateException}, 그 밖의 4xx·5xx·연결 오류·시간
   * 초과 → {@link ExternalServiceException}). 404 도 특별 취급하지 않는다 — 온톨로지가 사라졌다면 작업 행도 FK CASCADE 로 같이
   * 사라져 실패 기록이 아무 행도 바꾸지 않고, 행이 남아 있는 404 는 「요청 사용자에게 안 보임」이라 재시도해야 하므로 일반 실패와 같다. 시간 상한은 {@link
   * #TIMEOUT}(30초).
   */
  public void syncEntityTypeNodes(long ontologyId, long entityTypeId, long userId, long tenantId) {
    Map<String, Object> body = new HashMap<>();
    body.put("ontologyId", ontologyId);
    body.put("entityTypeId", entityTypeId);

    HttpHeaders delegation = new HttpHeaders();
    delegation.set(InternalCallHeaders.ON_BEHALF_OF, String.valueOf(userId));
    delegation.set(InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(tenantId));

    exchange("/agent/graph/sync-type-nodes", body, "엔티티 타입 노드 동기화", delegation);
  }

  /**
   * ai-agent POST /agent/graph/reconcile-relation — 관계 수정(이름 변경)·삭제에 맞춰 Neo4j 간선을 정리한다(WD-1673,
   * 멱등).
   *
   * <p>관계가 이미 DB 에서 사라졌을 수 있어, 편집 시점의 옛 이름·끝점 타입 id 를 함께 보낸다(ai-agent 폴백이 옛 간선을 찾는 데 쓴다). 대행 헤더는
   * {@link #syncEntityTypeNodes} 와 같이 인자로 받은 사용자·테넌트로 직접 싣는다(워커에는 요청 컨텍스트가 없다).
   *
   * <p>응답은 200 이어도 {@code "failed": true} 면 일부 간선을 못 고친 것이므로 {@link ExternalServiceException} 으로 올려
   * 워커가 재시도하게 한다. 바디를 읽지 못하면 성공으로 본다(호출 자체는 2xx 였고 멱등이라 다음 편집·재시도로 수렴한다).
   */
  public void reconcileRelation(
      long ontologyId,
      long relationId,
      String oldName,
      long subjectTypeId,
      long objectTypeId,
      long userId,
      long tenantId) {
    Map<String, Object> body = new HashMap<>();
    body.put("ontologyId", ontologyId);
    body.put("relationId", relationId);
    body.put("oldName", oldName);
    body.put("subjectTypeId", subjectTypeId);
    body.put("objectTypeId", objectTypeId);

    HttpHeaders delegation = new HttpHeaders();
    delegation.set(InternalCallHeaders.ON_BEHALF_OF, String.valueOf(userId));
    delegation.set(InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(tenantId));

    String raw = exchange("/agent/graph/reconcile-relation", body, "관계 간선 동기화", delegation);
    boolean failed = false;
    try {
      JsonNode failedNode =
          raw == null || raw.isBlank() ? null : objectMapper.readTree(raw).get("failed");
      failed = failedNode != null && failedNode.asBoolean(false);
    } catch (Exception e) {
      log.warn("[graph-mutation] reconcile-relation 응답 바디를 읽지 못했다 — 성공으로 처리한다", e);
    }
    if (failed) {
      throw new ExternalServiceException("AI 그래프 서비스가 관계 간선 동기화를 일부 처리하지 못했습니다(failed). 재시도합니다.");
    }
  }

  /**
   * 오류 매핑을 공유하는 POST 한 번의 실체. 대행 헤더를 인자로 받아, 요청 컨텍스트가 있는 호출({@link DelegationHeaders#require})과 없는
   * 호출(백그라운드 워커 — {@link #syncEntityTypeNodes})이 같은 409·400·전송 오류 처리를 쓴다. 모든 호출이 같은 시간 상한({@link
   * #TIMEOUT})을 쓴다.
   */
  private String exchange(String uri, Object body, String opLabel, HttpHeaders delegation) {
    return exchange(uri, body, opLabel, delegation, TIMEOUT);
  }

  /** 시간 상한을 호출별로 정하는 실체 — 판정 호출만 짧게 쓴다. */
  private String exchange(
      String uri, Object body, String opLabel, HttpHeaders delegation, Duration timeout) {
    try {
      // 본문은 공유 코덱(앱 매퍼 설정, AppJsonWebClients)이 쓴다(WD-793) — 골든 graphMutationClient_* 가 이 바이트를 못
      // 박는다.
      return webClient
          .post()
          .uri(uri)
          .headers(headers -> headers.addAll(delegation))
          .bodyValue(body)
          .retrieve()
          .onStatus(
              status -> status.value() == HttpStatus.CONFLICT.value(),
              response ->
                  response
                      .bodyToMono(String.class)
                      .defaultIfEmpty("")
                      .map(raw -> conflict(raw, opLabel)))
          // 400 은 "요청 계약 불일치"다 — 바디/헤더 스펙이 어긋났다는 뜻이고, 실제로 일어나는
          // 경우는 두 서비스 이미지의 버전 스큐다(예: 구버전 api 가 대행 헤더를 안 보냄).
          // 일반 catch 로 흘리면 "응답 코드 400" 문구만 남고 원격이 돌려준 사유가 버려지므로,
          // 여기서 바디를 읽어 로그에 남긴다(#313: 사용자 문구에는 내부 정보를 싣지 않는다).
          .onStatus(
              status -> status.value() == HttpStatus.BAD_REQUEST.value(),
              response ->
                  response
                      .bodyToMono(String.class)
                      .defaultIfEmpty("")
                      .map(raw -> contractMismatch(raw, opLabel, uri)))
          .bodyToMono(String.class)
          .defaultIfEmpty("")
          .timeout(timeout)
          .block();
    } catch (GraphConflictException e) {
      // 409 사유 전달용(#310) — 이미 사용자용 한국어 문구이므로 그대로 위임한다.
      throw e;
    } catch (ExternalServiceException e) {
      // 400 매핑에서 이미 사용자용 문구를 만들고 로그도 남겼다 — 일반 문구로 덧씌우지 않는다.
      throw e;
    } catch (RuntimeException e) {
      // 전송 계층 실패(연결 거부·5xx·타임아웃). 상세는 로그에만 남긴다(#313).
      log.error("[graph-mutation] {} 호출 실패 (uri={})", opLabel, uri, e);
      throw new ExternalServiceException(userFacingFailure(opLabel, e), e);
    }
  }

  /**
   * 하위 서비스 예외 문자열을 사용자 메시지로 그대로 올리지 않는다(#313).
   *
   * <p>WebClient 예외 메시지에는 {@code 502 Bad Gateway from POST
   * http://127.0.0.1:5020/agent/graph/set-property} 처럼 내부 호스트·포트·경로가 박혀 있어, 검수자에게 무의미할 뿐 아니라 내부 구조가
   * 브라우저로 샌다. 대신 무엇이 실패했고 지금 무엇을 하면 되는지만 남기고, 원인 추적에 필요한 원문은 위 {@code log.error}가 담당한다. 사용자 입력이 원인인
   * 실패는 이 경로로 오지 않는다 — ai-agent가 409 + 한국어 사유로 돌려주고(#310, #311) 위에서 통과된다.
   */
  private String userFacingFailure(String opLabel, RuntimeException e) {
    if (e instanceof WebClientResponseException res) {
      return "AI 그래프 서비스가 "
          + opLabel
          + " 요청을 처리하지 못했습니다(응답 코드 "
          + res.getStatusCode().value()
          + "). 잠시 후 다시 시도해 주세요.";
    }
    if (e.getCause() instanceof TimeoutException) {
      return "AI 그래프 서비스 응답이 "
          + TIMEOUT.toSeconds()
          + "초 안에 오지 않아 "
          + opLabel
          + "에 실패했습니다. 잠시 후 다시 시도해 주세요.";
    }
    return "AI 그래프 서비스에 연결할 수 없어 " + opLabel + "에 실패했습니다. 잠시 후 다시 시도해 주세요.";
  }

  /**
   * ai-agent 409(상태 충돌)의 사유를 그대로 사용자에게 올리기 위한 전용 예외(#310, #313).
   *
   * <p>{@link IllegalStateException}을 상속해 GlobalExceptionHandler의 409 매핑을 그대로 쓰되, 타입을 좁혀 둔다 —
   * Reactor가 던지는 다른 IllegalStateException(블로킹 타임아웃 등)의 내부 영문 문구가 "사용자용 사유"로 오인되어 그대로 노출되는 일을 막기
   * 위함이다. 그런 예외는 아래 RuntimeException 분기에서 정제된다. code 로 나눈 409 예외는 이 타입을 상속해야 사유가 그대로 올라간다(WD-1814).
   */
  private static class GraphConflictException extends IllegalStateException {
    GraphConflictException(String message) {
      super(message);
    }
  }

  /**
   * ai-agent 409 중 「대상 노드가 그래프에 없음」(code GRAPH_TARGET_MISSING) — 메시지에 내부 key 가 들어 있어 그대로 보여 주지 않고,
   * {@code ReviewItemService} 가 이 타입을 알아보고 화면 이름 문구로 바꾼다(WD-1695).
   */
  public static class GraphTargetMissingException extends GraphConflictException {
    public GraphTargetMissingException(String message) {
      super(message);
    }
  }

  /**
   * ai-agent 409 중 「지금 지식 모델이 허용하지 않음」(code ONTOLOGY_CONFORMANCE) — 메시지는 사용자용 문구지만, {@code
   * ReviewItemService} 가 이 타입을 알아보고 목록 「처리 불가」와 같은 사유로 바꿀 수 있게 구분한다(WD-1814).
   */
  public static class GraphConformanceException extends GraphConflictException {
    public GraphConformanceException(String message) {
      super(message);
    }
  }

  /** 409 바디의 code 로 대상 없음·온톨로지 위반 예외와 일반 거절을 가른다. */
  private GraphConflictException conflict(String rawBody, String opLabel) {
    String message = conflictMessage(rawBody, opLabel);
    try {
      String code = objectMapper.readTree(rawBody).path("code").asString(null);
      if (TARGET_MISSING_CODE.equals(code)) return new GraphTargetMissingException(message);
      if (CONFORMANCE_CODE.equals(code)) return new GraphConformanceException(message);
    } catch (Exception ignored) {
      // JSON 이 아니면 일반 거절로 둔다.
    }
    return new GraphConflictException(message);
  }

  /** 400(요청 계약 불일치) — 원격이 돌려준 사유는 로그에만 남기고, 사용자에게는 행동 문구만 준다. */
  private ExternalServiceException contractMismatch(String rawBody, String opLabel, String uri) {
    log.error("[graph-mutation] {} 요청이 400 으로 거부됐다 (uri={}, body={})", opLabel, uri, rawBody);
    return new ExternalServiceException(
        "AI 그래프 서비스가 " + opLabel + " 요청 형식을 거부했습니다(서비스 버전 불일치로 보입니다)." + " 관리자에게 문의해 주세요.");
  }

  /** 409 바디({"error":..,"message":..})에서 사용자용 사유를 뽑는다. 파싱 실패 시 일반 문구로 폴백. */
  private String conflictMessage(String rawBody, String opLabel) {
    try {
      JsonNode node = objectMapper.readTree(rawBody);
      String message = node.path("message").asString(null);
      if (message != null && !message.isBlank()) return message;
    } catch (Exception ignored) {
      // 바디가 JSON이 아니거나 비어 있음 — 아래 폴백 문구를 쓴다.
    }
    return "그래프에 반영할 대상이 없어 " + opLabel + "에 실패했습니다.";
  }
}
