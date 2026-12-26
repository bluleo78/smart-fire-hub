package com.smartfirehub.ontology.tablesync.service;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.smartfirehub.dataset.dto.DatasetRowValuesSerializer;
import com.smartfirehub.global.security.InternalCallHeaders;
import com.smartfirehub.global.util.AppJsonWebClients;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.repository.GraphCleanupTarget;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClient;
import tools.jackson.databind.annotation.JsonSerialize;
import tools.jackson.databind.node.ObjectNode;

/**
 * ai-agent 의 표 투영 실행 끝점(`/agent/graph/table-projections`) 클라이언트(WD-1833). 삭제한 데이터셋의 그래프 정리
 * 끝점(WD-2041)도 같은 인증으로 여기서 부른다.
 *
 * <p>사용자 없이 내부 토큰과 테넌트 헤더만으로 부른다. 2xx 가 아니거나 30초 안에 답이 없으면 예외다. 답을 보낸 뒤 응답을 잃어도 같은 답을 다시 보내지
 * 않는다(ai-agent 가 409 를 준다) — 재시도는 호출자가 작업 단위로 한다.
 */
@Component
public class TableProjectionClient {

  private static final String BASE = "/agent/graph/table-projections";

  private static final String CLEANUP = "/agent/graph/dataset-cleanups";

  /** 시작·답 호출의 시간 제한 — ai-agent 는 15초 안에 'working' 이라도 돌려준다. */
  private static final Duration TIMEOUT = Duration.ofSeconds(30);

  /** 취소는 최선 노력이라 짧게 둔다(실패해도 ai-agent 가 90초 뒤 스스로 버린다). */
  private static final Duration CANCEL_TIMEOUT = Duration.ofSeconds(5);

  private final WebClient webClient;

  public TableProjectionClient(
      @Value("${agent.url}") String agentUrl,
      @Value("${agent.internal-token}") String internalToken) {
    this.webClient =
        AppJsonWebClients.webClientBuilder()
            .baseUrl(agentUrl)
            .defaultHeader("Authorization", "Internal " + internalToken)
            .build();
  }

  /** 시작 본문과 'mapping' 답에 같은 모양으로 싣는 매핑 — ai-agent 가 두 spec 을 그대로 비교한다. */
  public record MappingDocument(MappingSpec spec, String status, long ontologyId) {
    static MappingDocument of(MappingResponse mapping) {
      return new MappingDocument(mapping.spec(), mapping.status(), mapping.ontologyId());
    }
  }

  /** 온톨로지 문서는 {@code {id, ...OntologyResponse}} 다 — ai-agent 가 id 를 매핑의 ontologyId 와 대조한다. */
  static ObjectNode ontologyDocument(long ontologyId, OntologyResponse ontology) {
    ObjectNode document = AppJsonWebClients.sharedMapper().valueToTree(ontology);
    document.put("id", ontologyId);
    return document;
  }

  /** {@code graphOntologyIds} 는 연결됐던 온톨로지(지금 것 포함) — ai-agent 가 앞 온톨로지의 남은 그래프를 정리한다(WD-1880). */
  public record StartRequest(
      long datasetId, MappingDocument mapping, ObjectNode ontology, List<Long> graphOntologyIds) {}

  /** ai-agent 요청에 대한 답. */
  public sealed interface Answer permits RowsAnswer, MappingAnswer, OntologyAnswer {}

  /** 행 한 쪽 — 값은 데이터 탭 응답과 같은 직렬화(2^53 밖 정수·소수는 문자열). */
  public record RowsAnswer(
      String kind,
      int page,
      @JsonSerialize(contentUsing = DatasetRowValuesSerializer.class)
          List<Map<String, Object>> rows,
      boolean hasMore)
      implements Answer {
    RowsAnswer(int page, List<Map<String, Object>> rows, boolean hasMore) {
      this("rows", page, rows, hasMore);
    }
  }

  /** 지금의 매핑 — 없어졌으면 {@code "mapping": null} 을 명시해 보낸다(키를 빼면 400). */
  public record MappingAnswer(
      String kind, @JsonInclude(JsonInclude.Include.ALWAYS) MappingDocument mapping)
      implements Answer {
    MappingAnswer(MappingDocument mapping) {
      this("mapping", mapping);
    }
  }

  public record OntologyAnswer(String kind, ObjectNode ontology) implements Answer {
    OntologyAnswer(ObjectNode ontology) {
      this("ontology", ontology);
    }
  }

  /** 'done' 의 투영 요약 중 이력에 남기는 수. */
  public record Summary(int rowCount, int nodeCount, int edgeCount) {}

  /** ai-agent 의 응답 — {@code state} 는 need·working·done·failed 이고 나머지 칸은 상태에 따라 있다. */
  public record Reply(
      long progress,
      long rowsDone,
      String state,
      String need,
      int page,
      Summary summary,
      String outcome,
      String reason,
      String message) {}

  public record Started(String runId, Reply reply) {}

  private record NextRequest(@JsonInclude(JsonInclude.Include.NON_NULL) Answer answer) {}

  /** 새 실행을 시작한다. */
  public Started start(long tenantId, StartRequest request) {
    return post(tenantId, BASE, request, Started.class);
  }

  /** 답을 넘기고(null 이면 답 없이) 다음 요청·결과를 받는다. */
  public Reply next(long tenantId, String runId, Answer answer) {
    return post(tenantId, BASE + "/" + runId + "/next", new NextRequest(answer), Reply.class);
  }

  /** 실행을 버린다(없는 실행이어도 204). */
  public void cancel(long tenantId, String runId) {
    webClient
        .delete()
        .uri(BASE + "/{runId}", runId)
        .header(InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(tenantId))
        .retrieve()
        .toBodilessEntity()
        .timeout(CANCEL_TIMEOUT)
        .block();
  }

  /** 온톨로지 하나의 정리 결과 — {@code clean} 이면 그 데이터셋의 노드·관계가 남지 않았다. */
  public record CleanupResult(long ontologyId, boolean clean) {}

  private record CleanupRequest(
      long datasetId, List<Long> ontologyIds, List<Long> deletedDatasetIds) {}

  private record CleanupResponse(List<CleanupResult> results) {}

  /** 집은 삭제 데이터셋이 그 온톨로지들의 그래프에 남긴 것을 지우게 한다(WD-2041). */
  public List<CleanupResult> cleanupDataset(long tenantId, GraphCleanupTarget target) {
    CleanupResponse response =
        post(
            tenantId,
            CLEANUP,
            new CleanupRequest(
                target.datasetId(), target.ontologyIds(), target.otherDeletedDatasetIds()),
            CleanupResponse.class);
    // 본문이 없거나 결과가 빠지면 확인된 것이 없는 것으로 본다.
    return response == null || response.results() == null ? List.of() : response.results();
  }

  private <T> T post(long tenantId, String uri, Object body, Class<T> type) {
    return webClient
        .post()
        .uri(uri)
        .header(InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(tenantId))
        .bodyValue(body)
        .retrieve()
        .bodyToMono(type)
        .timeout(TIMEOUT)
        .block();
  }
}
