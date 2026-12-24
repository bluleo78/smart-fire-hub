package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.dto.GraphSyncFinishRequest;
import com.smartfirehub.ontology.tablesync.dto.GraphSyncLeaseResponse;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 표 그래프 반영의 상태 조회·다시 시도·채팅 임대(WD-1833).
 *
 * <p><b>열람 검사.</b> 데이터셋 경로(/datasets/{id}/…)의 메서드는 {@code DatasetAccessInterceptor} 가 이미 VIEW 와 AI
 * 정책을 판정한 뒤에 불린다. 온톨로지 목록만 여기서 가시성 조건을 건다.
 *
 * <p><b>이력.</b> 채팅 투영의 적재 이력은 ai-agent 도구(graphrag_project_table)가 직접 남기므로 끝내기에서는 남기지 않는다.
 */
@Service
public class TableGraphSyncService {

  static final String CHAT_FAILED = "채팅에서 실행한 그래프 반영이 실패했습니다. 잠시 뒤 자동으로 다시 시도합니다.";

  private final TableGraphSyncRepository repository;
  private final OntologyRepository ontologyRepository;
  private final DatasetAccessGuard datasetAccessGuard;
  private final GraphOntologySourceRepository sourceRepository;
  private final Duration lease;

  public TableGraphSyncService(
      TableGraphSyncRepository repository,
      OntologyRepository ontologyRepository,
      DatasetAccessGuard datasetAccessGuard,
      GraphOntologySourceRepository sourceRepository,
      @Value("${firehub.table-graph-sync.lease-seconds:180}") long leaseSeconds) {
    this.repository = repository;
    this.ontologyRepository = ontologyRepository;
    this.datasetAccessGuard = datasetAccessGuard;
    this.sourceRepository = sourceRepository;
    this.lease = Duration.ofSeconds(leaseSeconds);
  }

  /**
   * 온톨로지에 활성 매핑이 있는 데이터셋 중 요청자가 볼 수 있는 것의 상태.
   *
   * @throws com.smartfirehub.ontology.exception.OntologyNotFoundException 없거나 다른 테넌트의 온톨로지
   */
  public List<TableGraphSyncRow> listByOntology(long ontologyId) {
    // 존재·소유 확인(RLS) — 빈 목록이 아니라 다른 온톨로지 끝점과 같은 404 를 낸다.
    ontologyRepository.findById(ontologyId);
    return repository.findByOntology(ontologyId, datasetAccessGuard.visibility());
  }

  /** 사용자의 다시 시도. 활성 매핑이 없으면 404. */
  public TableGraphSyncRow retry(long datasetId) {
    if (!repository.retry(datasetId, Instant.now())) {
      throw noActiveMapping();
    }
    return repository.findByDataset(datasetId).orElseThrow(TableGraphSyncService::noActiveMapping);
  }

  /** 채팅 투영 임대. 활성 매핑이 없으면 404, 이미 도는 중이면 409. */
  public GraphSyncLeaseResponse lease(long datasetId) {
    // claimDataset 은 매핑을 보지 않으므로 먼저 확인한다.
    if (!repository.hasActiveMapping(datasetId)) {
      throw noActiveMapping();
    }
    // 채팅 투영이 앞 온톨로지의 남은 그래프를 정리할 대상(WD-1880). 임대보다 먼저 읽는다 — 임대 뒤에 읽다 실패하면
    // 호출자가 token 을 받지 못해, 아무도 돌지 않는데 임대가 끝날 때까지 409 가 난다.
    List<Long> graphOntologyIds = sourceRepository.findOntologyIds(datasetId);
    Instant now = Instant.now();
    String token =
        repository
            .claimDataset(datasetId, now, now.minus(lease))
            .orElseThrow(
                () ->
                    new CodedApiException(
                        HttpStatus.CONFLICT, "GRAPH_SYNC_RUNNING", "이 데이터셋은 이미 그래프에 반영하는 중입니다."))
            .claimToken();
    return new GraphSyncLeaseResponse(token, graphOntologyIds);
  }

  /** 임대 심장박동. 임대를 잃었으면 409 — 호출자는 쓰기를 멈춘다. */
  public void heartbeat(long datasetId, String token, long rowsDone) {
    if (!repository.heartbeat(datasetId, token, Instant.now(), rowsDone)) {
      throw new CodedApiException(
          HttpStatus.CONFLICT, "GRAPH_SYNC_LEASE_LOST", "그래프 반영 임대를 잃었습니다.");
    }
  }

  /** 임대 끝내기. token 이 맞지 않으면(회수·재임대) 아무것도 쓰지 않는다. */
  public void finish(long datasetId, String token, GraphSyncFinishRequest request) {
    Instant now = Instant.now();
    switch (request.outcome()) {
      case SUCCESS -> repository.complete(datasetId, token, now);
      case RETRY -> TableGraphSyncClosing.requeue(repository, datasetId, token, now);
      case FAILED -> {
        String error = request.error();
        TableGraphSyncClosing.fail(
            repository,
            datasetId,
            token,
            now,
            error == null || error.isBlank() ? CHAT_FAILED : error);
      }
    }
  }

  /** 활성 매핑이 없는 데이터셋의 404 — 다시 시도·채팅 임대가 같은 코드로 답한다. */
  private static CodedApiException noActiveMapping() {
    return new CodedApiException(
        HttpStatus.NOT_FOUND, "GRAPH_SYNC_NO_ACTIVE_MAPPING", "활성 매핑이 없는 데이터셋입니다.");
  }
}
