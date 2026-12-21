package com.smartfirehub.ontology.sync.repository;

import com.smartfirehub.ontology.sync.GraphSyncJob;
import java.time.Instant;
import java.util.List;

/**
 * 그래프 반영 작업 큐({@code graph_sync_job}) 접근 인터페이스(WD-1670). 타입 편집 서비스가 {@link #enqueue} 로 적고, 워커가 나머지로
 * 집고 끝낸다.
 *
 * <p><b>테넌트.</b> 모든 메서드는 호출 스레드의 {@code TenantContext} 테넌트 범위에서만 동작한다 — 구현의 클래스 레벨 트랜잭션이 테넌트 GUC 를
 * 심고 RLS 가 다른 테넌트 행을 가린다(메서드에 테넌트 인자가 없다). 워커는 테넌트마다 {@code TenantContext.runScoped} 안에서 부른다.
 *
 * <p><b>세대(generation).</b> 편집(enqueue)할 때마다 +1 이다. 워커가 집을 때 그때의 세대를 {@code claimed_generation} 에
 * 적고, 끝낼 때 지금 세대와 다르면 실행 중 다시 편집된 것이라 결과(성공이든 실패든)를 버리고 곧바로 다시 돌게 한다. 비교는 완료·실패 갱신 한 문장 안에서 한다.
 *
 * <p>온톨로지 존재 확인({@code ontologyExists})은 이 저장소의 일이 아니다 — 워커가 기존 온톨로지 저장소에서 조회한다.
 */
public interface GraphSyncJobRepository {

  /**
   * 엔티티 타입 하나의 반영 작업을 적는다(같은 PG 트랜잭션 안에서 부른다).
   *
   * <p>행이 없으면 {@code PENDING}·시도 0·다음 시도 지금·세대 1 로 만든다. 있으면 세대를 +1 하고 {@code requested_by_user_id}
   * 를 갱신하되, {@code RUNNING} 이면 상태·claim 을 그대로 둔다(두 번째 실행이 겹치지 않게 — 끝날 때 세대 차이로 다시 돈다). 그 밖({@code
   * PENDING}·{@code DONE})이면 {@code PENDING}·시도 0·다음 시도 지금으로 되돌리고 claim 을 푼다. UPDATE 를 먼저 하고 0건이면
   * INSERT 한다(같은 온톨로지 편집은 온톨로지 행 잠금으로 직렬이라 경합이 없고, 유일키는 안전망이다).
   *
   * @param requestedByUserId 요청 사용자 id. null 이면 이미 적힌 값을 덮지 않는다.
   */
  void enqueue(long ontologyId, long entityTypeId, Long requestedByUserId);

  /**
   * 관계 하나의 반영 작업(kind=RELATION)을 적는다(WD-1673). 세대·상태 규칙은 {@link #enqueue} 와 같고, 관계 칸({@code
   * old_name}· {@code subject_type_id}·{@code object_type_id})만 다르다.
   *
   * <p>관계 칸은 {@code PENDING}·{@code RUNNING} 행에서는 이미 적힌 값을 유지한다 — 이름을 두 번 바꿔도 아직 그래프에 반영되지 않은 가장
   * 처음의 옛 이름이 남아야 ai-agent 가 옛 간선을 찾는다. {@code DONE} 행이거나 새 행이면 이번 값으로 덮는다(그래프가 이미 맞춰졌으니 지금 이름이 새
   * 기준).
   *
   * @param oldName 편집 직전의 관계 이름
   * @param subjectTypeId 편집 직전의 주어 끝점 타입 id
   * @param objectTypeId 편집 직전의 목적어 끝점 타입 id
   */
  void enqueueRelation(
      long ontologyId,
      long relationId,
      String oldName,
      long subjectTypeId,
      long objectTypeId,
      Long requestedByUserId);

  /**
   * 다음 시도 시각이 {@code now} 이하인 {@code PENDING} 작업을 {@code next_attempt_at} 순으로 최대 {@code batchSize}
   * 건 집는다. 선택({@code SKIP LOCKED})과 {@code RUNNING}·{@code claimed_at}·{@code claimed_by}·{@code
   * claimed_generation=generation} 표시를 한 트랜잭션에서 한다.
   */
  List<GraphSyncJob> claimDue(Instant now, int batchSize, String instanceId);

  /**
   * 반영 성공을 기록한다. 집은 워커({@code claimed_by})의 {@code RUNNING} 행만 바뀐다(아니면 0건). 세대가 집을 때와 같으면 {@code
   * DONE}(claim 해제·{@code last_error} 지움), 달라졌으면 {@code PENDING}·시도 0·다음 시도 지금·claim 해제로 다시 돌린다.
   */
  void complete(long id, String instanceId);

  /**
   * 반영 실패를 기록한다. {@link #complete} 와 같은 조건에서, 세대가 같으면 {@code PENDING}·시도 {@code newAttemptCount}·다음
   * 시도 {@code nextAttemptAt}·{@code last_error}(Tibero 는 길이 한도로 잘림)·{@code last_error_at}·claim 해제로
   * 물러남을 예약한다. 세대가 달라졌으면 옛 세대의 실패라 {@link #complete} 의 재편집 분기와 같이 시도 0 으로 즉시 대기시킨다.
   */
  void fail(long id, String instanceId, int newAttemptCount, Instant nextAttemptAt, String error);

  /**
   * lease 가 지난 좀비를 대기로 되돌린다 — {@code RUNNING} 이고 {@code claimed_at < cutoff} 인 행을 {@code
   * PENDING}·claim 해제로 바꾼다(시도 횟수는 유지). 워커가 매 순회 앞에 부른다.
   *
   * @return 되돌린 건수
   */
  int reclaimZombies(Instant cutoff);

  /** 적체 지표용 — {@code PENDING} 이면서 시도 횟수가 {@code attemptThreshold} 를 넘은 작업 수(현재 테넌트). */
  long countStuck(int attemptThreshold);
}
