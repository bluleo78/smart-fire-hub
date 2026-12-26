package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.ontology.repository.GraphCleanupTarget;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClientResponseException;

/**
 * 삭제한 표 데이터셋이 그래프에 남긴 노드·관계를 ai-agent 에 지우게 하고, 다 지워졌다고 확인된 온톨로지의 출처 행만 지운다(WD-2041). 출처 행이 남아 있는
 * 동안에는 일반 사용자에게 계속 막힌다(fail-closed).
 *
 * <p>{@code @Transactional} 을 붙이지 않는다 — DB 호출은 저장소가 하나씩 트랜잭션을 열고, HTTP 는 그 밖에서 부른다. 실패는 따로 적지 않는다:
 * 집을 때 이미 예정이 뒤로 밀려 있어 그때 다시 집힌다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DeletedDatasetGraphCleaner {

  private final GraphOntologySourceRepository sourceRepository;
  private final TableProjectionClient client;

  /**
   * 지금 테넌트에서 때가 된 정리 한 건을 처리한다. 예외를 밖으로 던지지 않는다 — 정리 실패가 워커의 다른 일을 막지 않게.
   *
   * @param tenantId 호출 스레드의 {@code TenantContext} 와 같은 테넌트(ai-agent 에 헤더로 싣는다)
   * @return 한 건을 집었으면 true(정리에 실패해도 true)
   */
  public boolean cleanOne(long tenantId) {
    Optional<GraphCleanupTarget> claimed = Optional.empty();
    try {
      claimed = sourceRepository.claimDueCleanup(Instant.now());
      claimed.ifPresent(target -> clean(tenantId, target));
    } catch (Exception e) {
      // 응답 본문·예외 메시지는 남기지 않는다(행 값이 섞일 수 있다) — 종류와 상태 코드만.
      log.warn(
          "삭제한 데이터셋의 그래프 정리 실패: datasetId={} 종류={} 상태={}",
          claimed.map(t -> String.valueOf(t.datasetId())).orElse("-"),
          e.getClass().getName(),
          e instanceof WebClientResponseException response
              ? String.valueOf(response.getStatusCode().value())
              : "-");
    }
    return claimed.isPresent();
  }

  private void clean(long tenantId, GraphCleanupTarget target) {
    // 요청했는데 아직 clean 이 확인되지 않은 온톨로지 — 확인될 때마다 뺀다.
    Set<Long> unconfirmed = new LinkedHashSet<>(target.ontologyIds());
    for (TableProjectionClient.CleanupResult result : client.cleanupDataset(tenantId, target)) {
      // 남은 것이 있는 온톨로지는 출처를 둔다 — 다음 예정 때 다시 지운다. 요청하지 않은 id 는 무시한다.
      if (result.clean() && unconfirmed.remove(result.ontologyId())) {
        sourceRepository.removeCleaned(target.datasetId(), result.ontologyId());
      }
    }
    // 끝나지 않는 정리는 예외가 없어 여기서 남기지 않으면 보이지 않는다. 응답 본문은 싣지 않고 id 만 남긴다.
    if (!unconfirmed.isEmpty()) {
      log.warn(
          "삭제한 데이터셋의 그래프 정리 미완료: datasetId={} ontologyIds={}", target.datasetId(), unconfirmed);
    }
  }
}
