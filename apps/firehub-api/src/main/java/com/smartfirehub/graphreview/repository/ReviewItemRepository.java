package com.smartfirehub.graphreview.repository;

import com.smartfirehub.graphreview.dto.ReviewItemCursor;
import com.smartfirehub.graphreview.dto.ReviewItemRecord;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import java.util.List;
import java.util.Optional;

/**
 * 그래프 검토 대기 항목(graph_review_item 테이블) 저장·조회 리포지토리. 데이터셋 이름은 dataset 과 조인해 읽는다.
 *
 * <p>구현은 {@code JooqReviewItemRepository}(jOOQ/PostgreSQL) 이다 — WD-485.
 */
public interface ReviewItemRepository {

  /**
   * pending 항목을 upsert 등록한다. 같은 데이터셋에 (item_type, dedupe_key)가 이미 있으면 무시한다(재적재 중복 방지).
   *
   * <p>중복 판정이 데이터셋 단위인 이유(V134): 테넌트 단위였을 때는 볼 수 없는 데이터셋의 같은 키가 이 등록을 흡수해, 등록한 항목이 어느 목록에도 나타나지 않는
   * 것으로 숨김 데이터셋에 그 이름이 있다는 사실이 드러났다(존재 오라클).
   */
  void upsertPending(
      String itemType,
      String dedupeKey,
      Long datasetId,
      String signalType,
      Double signalScore,
      String reason,
      String payloadJson);

  /**
   * 한 데이터셋의 (item_type, dedupe_key) 대기 항목(WD-1759). pending 이 아니거나 없으면 empty. 재등록 때 근거를 잃은 항목인지
   * 판정하려고 읽는다. 등록 경로 전용이라 가시성 필터가 없다 — 사용자에게 보여 주는 조회에 쓰지 않는다. datasetId 는 등록이 필수로 받으므로 null 이 아니다.
   */
  Optional<ReviewItemRecord> findPendingByKey(String itemType, String dedupeKey, Long datasetId);

  /**
   * 한 데이터셋의 (item_type, dedupe_key) 항목을 상태와 상관없이 읽는다(WD-1920). 속성 항목이 옛 이름 키를 이어 쓸지 정할 때 쓴다 — 거부된 옛
   * 항목도 봐야 같은 값이 다시 올라오지 않는다. {@link #findPendingByKey} 와 같이 등록 경로 전용이라 가시성 필터가 없다.
   */
  Optional<ReviewItemRecord> findByKey(String itemType, String dedupeKey, Long datasetId);

  /**
   * 한 데이터셋의 대기 항목 전부, 등록순(WD-1764). 근거를 잃은 항목을 정리할 때 쓴다. 가시성 필터가 없다 — 서비스가 데이터셋 조회 권한(requireView)을
   * 확인한 뒤에만 부른다.
   */
  List<ReviewItemRecord> findPendingByDataset(long datasetId);

  /**
   * 대기 항목을 지운다(WD-1759) — 근거를 잃은 항목을 새 등록으로 바꾸기 전과 정리(WD-1764)에 쓴다. pending 일 때만 지우므로 그사이 승인·거부된
   * 항목은 남는다.
   *
   * @return 지웠으면 true
   */
  boolean deletePending(long id);

  /**
   * 한 데이터셋의 대기 항목 수(WD-1819) — 데이터셋 삭제 전에 함께 사라질 건수를 알린다. 가시성 필터가 없다 — 서비스가 데이터셋 접근을 확인한 뒤에만 부른다.
   */
  int countPendingByDataset(long datasetId);

  /**
   * 한 데이터셋의 대기 항목을 모두 지운다(WD-1819) — 데이터셋 삭제 트랜잭션 전용. pending 만 지우므로 승인·거부 기록은 남는다.
   *
   * @return 지운 행 수
   */
  int deletePendingByDataset(long datasetId);

  /**
   * (item_type, dedupe_key)의 기존 결정 상태. 없으면 empty(ingest는 이를 LLM 재호출 신호로 해석).
   *
   * <p>보안 등급(후속 F2): 출처 데이터셋을 볼 수 없는 항목은 <b>없는 항목과 똑같이</b> empty 로 돌려준다 — 이름만 넣어 상태를 물을 수 있는 조회라,
   * 거르지 않으면 숨김 데이터셋에 그 이름이 있는지·어떻게 판정됐는지가 드러나는 존재 오라클이 된다.
   *
   * <p>V134 이후 같은 키가 데이터셋마다 한 건씩 있을 수 있다. 조회 요청에는 데이터셋이 없으므로(ai-agent 계약 유지) 볼 수 있는 행들 중 하나를 고른다 —
   * 사람이 내린 결정(approved/rejected)을 pending 보다 우선하고, 결정끼리는 가장 최근 결정을 따른다. 테넌트 단위 시절 "한 번 내린 결정을 이후
   * ingest 가 재사용한다"는 의미를 볼 수 있는 범위 안에서 유지하기 위함이다.
   */
  Optional<String> findDecisionStatus(
      String itemType, String dedupeKey, DatasetVisibility visibility);

  /**
   * 검수 항목 목록 — status로 필터하고, itemType이 주어지면 해당 타입만 추린다(null이면 전체 타입). 등록순.
   *
   * <p>status를 하드코딩했던 예전 구현은 컨트롤러가 받은 status 파라미터를 조용히 무시해, approved/rejected를 요청해도 pending 행을 돌려주는
   * 조용한 오답이었다(#318). 허용값 검증은 서비스가 담당한다.
   *
   * <p>limit이 null이면(호출자가 페이지 파라미터를 안 준 경우) 기존과 동일하게 전체를 반환한다 — opt-in 페이지네이션(#422). offset은 limit이
   * 있을 때만 의미가 있다(null이면 0으로 취급). CREATED_AT은 대량 인제스트마다 동시에 여러 행이 꽂혀 유일하지 않다 — ID를 2차 정렬키로 넣지 않으면
   * 페이지 경계에서 동시각 행이 누락되거나 중복될 수 있다.
   */
  List<ReviewItemRecord> findByStatus(
      String status, String itemType, Integer offset, Integer limit, DatasetVisibility visibility);

  /**
   * {@link #findByStatus} 와 같은 필터·정렬로 커서 (createdAt, id) 뒤의 행을 limit 건까지 읽는다(WD-1721 키셋 페이징). 커서 행
   * 자체가 그사이 처리돼도 값 비교라 결과가 같다.
   */
  List<ReviewItemRecord> findByStatusAfter(
      String status,
      String itemType,
      ReviewItemCursor after,
      int limit,
      DatasetVisibility visibility);

  Optional<ReviewItemRecord> findById(long id);

  /** 승인/거부 처리 — status·decided_by·decided_at 갱신. */
  void updateStatus(long id, String status, long decidedBy);

  /**
   * 검수 결정(승인·거부) 동안 항목 행을 잠근다(SELECT … FOR UPDATE SKIP LOCKED, WD-428). 잠금은 호출하는 쪽 트랜잭션이 끝날 때 풀린다.
   * 예전에는 pending 확인과 상태 갱신 사이에 잠금이 없어, 승인이 그래프를 바꾸는 수백 ms 사이에 들어온 거부도 pending 으로 보고 「거부했습니다」를 돌려준 뒤
   * 승인이 approved 로 덮어썼다.
   *
   * <p>다른 결정이 잠그고 있으면 기다리지 않는다(WD-1888) — 기다리는 동안 DB 연결과 승인 자리를 쥐어, 같은 항목에 요청이 몰리면 다른 항목의 승인과 다른
   * 화면까지 멈췄다. NOWAIT 대신 SKIP LOCKED 를 쓰는 이유: 실패가 오류가 아니라 0행이라 PG 트랜잭션이 중단되지 않아, 이어서 항목을 볼 수 있는지·이미
   * 처리됐는지 읽을 수 있다.
   *
   * @return 잠갔으면 true. 다른 트랜잭션이 잠그고 있거나 그런 항목이 없으면 false
   */
  boolean tryLockForDecision(long id);
}
