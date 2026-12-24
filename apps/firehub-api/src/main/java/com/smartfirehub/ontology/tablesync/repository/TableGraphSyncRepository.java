package com.smartfirehub.ontology.tablesync.repository;

import com.smartfirehub.ontology.tablesync.TableGraphSyncJob;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

/**
 * 표 데이터 자동 그래프 반영 작업 표({@code table_graph_sync}) 접근 인터페이스(WD-1833). 데이터셋마다 한 행이다.
 *
 * <p><b>테넌트.</b> 모든 메서드는 호출 스레드의 {@code TenantContext} 테넌트 범위에서만 동작한다 — 구현의 클래스 레벨 트랜잭션이 테넌트 GUC 를
 * 심고 RLS 가 다른 테넌트 행을 가린다.
 *
 * <p><b>token.</b> 집을 때마다 새 token 을 적고, 심장박동·끝내기는 token 이 맞는 RUNNING 행만 바꾼다. false 는 임대를 잃었다는 뜻이다.
 */
public interface TableGraphSyncRepository {

  /** 편집이 조용해지기를 기다리는 시간. */
  Duration DEBOUNCE = Duration.ofSeconds(10);

  /** 편집이 계속 이어져도 첫 요청부터 이 시간은 넘기지 않는다. */
  Duration MAX_WAIT = Duration.ofSeconds(30);

  /** 도는 중 편집된 작업을 끝낸 뒤 다시 돌기까지의 시간. */
  Duration RERUN_AFTER_COMPLETE = Duration.ofSeconds(5);

  /** 등록 뒤 다음 시도 시각 — min(지금+10초, 첫 요청+30초). */
  static Instant debouncedNextAttempt(Instant now, Instant firstRequestedAt) {
    Instant quiet = now.plus(DEBOUNCE);
    Instant cap = firstRequestedAt.plus(MAX_WAIT);
    return quiet.isBefore(cap) ? quiet : cap;
  }

  /**
   * 데이터셋의 반영을 등록한다. 쓰기 본문이 끝난 뒤(커밋 직전)에 부른다. 새 행은 데이터셋 행을 KEY SHARE 로 잡고 넣는다. RUNNING 이거나 실패로 대기
   * 중이면 세대만 올리고, 언제나 row_count 를 비운다. 여러 건을 부를 때는 dataset_id 오름차순으로 부른다.
   *
   * @param changedBy 기록용 변경자(null 이면 적힌 값 유지)
   * @return 활성 매핑이 없으면 false
   */
  boolean request(long datasetId, Long changedBy, Instant now);

  /**
   * 때가 된 PENDING 한 건을 집는다(SKIP LOCKED). 배포 시드 행(반영한 적 없음·세대 1·오류 없음)은 맨 뒤다.
   *
   * @param maxRowCount null 이면 제한 없음, 아니면 row_count 가 null 이거나 이 값 이하인 것만
   */
  Optional<TableGraphSyncJob> claimDue(Instant now, Long maxRowCount);

  /**
   * 채팅 투영 임대 — 시각과 상관없이 PENDING·DONE, 또는 heartbeat 가 {@code staleBefore} 보다 오래된 RUNNING 을 집는다. 행이
   * 없으면 만든다. 도는 중이거나 데이터셋이 없으면 empty.
   */
  Optional<TableGraphSyncJob> claimDataset(long datasetId, Instant now, Instant staleBefore);

  boolean heartbeat(long datasetId, String token, Instant now, long progressRows);

  boolean saveRowCount(long datasetId, String token, long rowCount);

  /** 시도 횟수를 유지한 채 즉시 PENDING 으로 내려놓는다. */
  boolean release(long datasetId, String token, Instant now);

  /** 성공 — 세대가 같으면 DONE, 다르면 5초 뒤 다시. 두 경우 모두 last_synced_at 을 적고 오류·시도를 지운다. */
  boolean complete(long datasetId, String token, Instant now);

  /** 할 일이 없어 닫는다 — {@link #complete} 와 같지만 그래프에 반영한 것이 없으므로 last_synced_at 은 그대로 둔다. */
  boolean completeWithoutSync(long datasetId, String token, Instant now);

  /** 미완 — 오류 없이 PENDING 으로 돌리고 첫 요청 시각을 새로 잡는다. 시도 횟수는 그대로 둔다. */
  boolean requeue(long datasetId, String token, Instant nextAttemptAt);

  /** 실패 — PENDING·시도+1·오류 기록. 도는 중 편집됐어도 오류를 남긴다. */
  boolean fail(long datasetId, String token, Instant now, Instant nextAttemptAt, String error);

  /**
   * heartbeat 가 {@code staleBefore} 보다 오래된 RUNNING 을 즉시 PENDING 으로(시도 유지). 잠긴 행은 건너뛴다.
   *
   * @return 되돌린 건수
   */
  int reclaimStale(Instant staleBefore, Instant now);

  /**
   * 사용자의 다시 시도 — PENDING·즉시·시도 0·오류 지움. RUNNING 이면 시도 횟수만 0 으로 되돌린다 — 이번 실행이 실패해도 물러남이 처음부터 시작해 곧
   * 다시 돈다.
   *
   * @return 활성 매핑이 없으면 false
   */
  boolean retry(long datasetId, Instant now);

  /** 현재 테넌트의 활성 매핑 데이터셋을 모두 등록하고 건수를 돌려준다. */
  int requestAllActive(Instant now);

  boolean hasActiveMapping(long datasetId);

  /** 이 온톨로지에 활성 매핑이 있고 작업 행이 있는 데이터셋 중 볼 수 있는 것(dataset_id 순). */
  List<TableGraphSyncRow> findByOntology(long ontologyId, DatasetVisibility visibility);

  /** 데이터셋의 작업 행(열람 검사 없음 — 호출자가 한다). */
  Optional<TableGraphSyncRow> findByDataset(long datasetId);
}
