package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.global.platformdb.mybatis.TiberoTextLimits;
import com.smartfirehub.ontology.sync.service.GraphSyncBackoff;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import java.time.Duration;
import java.time.Instant;

/** 미완·실패로 닫는 규칙(WD-1833) — 워커와 채팅 임대가 같은 간격·문구 한도를 쓰게 한 곳에 둔다. */
final class TableGraphSyncClosing {

  /** 미완(도는 중 표·매핑이 바뀜) 뒤 다시 돌기까지. */
  private static final Duration RETRY_AFTER = Duration.ofSeconds(30);

  private static final int MAX_ERROR_LENGTH = 1000;

  private TableGraphSyncClosing() {}

  /** 미완으로 닫는다. 임대를 잃었으면 false. */
  static boolean requeue(
      TableGraphSyncRepository repository, long datasetId, String token, Instant now) {
    return repository.requeue(datasetId, token, now.plus(RETRY_AFTER));
  }

  /**
   * 실패로 닫는다. 물러남은 집을 때가 아니라 지금 DB 의 시도 횟수로 정한다 — 도는 중 사용자가 다시 시도를 눌러 0 으로 되돌렸으면 첫 실패처럼 곧 다시 돈다. 임대를
   * 잃었으면 저장소가 token 으로 걸러 false.
   */
  static boolean fail(
      TableGraphSyncRepository repository,
      long datasetId,
      String token,
      Instant now,
      String error) {
    int attempts =
        repository.findByDataset(datasetId).map(TableGraphSyncRow::attemptCount).orElse(0) + 1;
    return repository.fail(
        datasetId,
        token,
        now,
        now.plus(GraphSyncBackoff.delayFor(attempts)),
        TiberoTextLimits.truncate(error, MAX_ERROR_LENGTH));
  }
}
