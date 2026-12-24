package com.smartfirehub.graphreview.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.graphreview.dto.ReviewItemCursor;
import com.smartfirehub.graphreview.dto.ReviewItemRecord;
import com.smartfirehub.securitylevel.repository.mybatis.MyBatisDatasetVisibility.VisibilityParams;
import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;

/**
 * graph_review_item MyBatis 매퍼(WD-487 PoC). SQL 은 {@code mybatis/graphreview/ReviewItemMapper.xml}.
 *
 * <p>리포지토리 계약({@code ReviewItemRepository})의 의미 처리(offset 기본값·0행 예외 등)는 {@link
 * MyBatisReviewItemRepository} 가 맡고, 이 인터페이스는 문장 1:1 바인딩만 한다. 가시성 파라미터는 공유 조각 규약대로 {@code vis} 이름으로
 * 받는다.
 */
@PlatformMapper
public interface ReviewItemMapper {

  /** pending 등록 — 같은 (tenant, item_type, dataset, dedupe_key) 가 있으면 아무것도 하지 않는다. */
  int insertPendingIgnoreDuplicate(
      @Param("itemType") String itemType,
      @Param("dedupeKey") String dedupeKey,
      @Param("datasetId") Long datasetId,
      @Param("signalType") String signalType,
      @Param("signalScore") Double signalScore,
      @Param("reason") String reason,
      @Param("payloadJson") String payloadJson);

  /** 한 데이터셋의 같은 키 pending 행. 없으면 null(WD-1759). */
  ReviewItemRecord findPendingByKey(
      @Param("itemType") String itemType,
      @Param("dedupeKey") String dedupeKey,
      @Param("datasetId") Long datasetId);

  /** 한 데이터셋의 같은 키 행 — 상태를 가리지 않는다. 없으면 null(WD-1920). */
  ReviewItemRecord findByKey(
      @Param("itemType") String itemType,
      @Param("dedupeKey") String dedupeKey,
      @Param("datasetId") Long datasetId);

  /** 한 데이터셋의 pending 행 전부, 등록순(WD-1764). */
  List<ReviewItemRecord> findPendingByDataset(@Param("datasetId") long datasetId);

  /** pending 일 때만 지운다(WD-1759). 지운 행 수를 돌려준다. */
  int deletePending(@Param("id") Long id);

  /** 한 데이터셋의 pending 행 수(WD-1819). */
  int countPendingByDataset(@Param("datasetId") long datasetId);

  /** 한 데이터셋의 pending 행을 모두 지운다(WD-1819). 지운 행 수를 돌려준다. */
  int deletePendingByDataset(@Param("datasetId") long datasetId);

  /** 볼 수 있는 행 중 결정 상태 하나(결정 우선·최근 결정 우선). 없으면 null. */
  String findDecisionStatus(
      @Param("itemType") String itemType,
      @Param("dedupeKey") String dedupeKey,
      @Param("vis") VisibilityParams vis);

  /** status(+itemType) 목록, 등록순. limit 이 null 이면 전체. after 가 있으면 그 커서 뒤의 행만(WD-1721). */
  List<ReviewItemRecord> findByStatus(
      @Param("status") String status,
      @Param("itemType") String itemType,
      @Param("offset") int offset,
      @Param("limit") Integer limit,
      @Param("after") ReviewItemCursor after,
      @Param("vis") VisibilityParams vis);

  /** id 단건. 없으면 null. */
  ReviewItemRecord findById(@Param("id") Long id);

  /** pending 일 때만 결정을 기록한다. 바뀐 행 수를 돌려준다. */
  int updateStatusIfPending(
      @Param("id") Long id,
      @Param("status") String status,
      @Param("decidedBy") Long decidedBy,
      @Param("decidedAt") LocalDateTime decidedAt);

  /** 행 잠금(SELECT … FOR UPDATE SKIP LOCKED). 잠근 id 목록 — 다른 트랜잭션이 잠갔거나 없는 항목이면 비어 있다. */
  List<Long> tryLockForDecision(@Param("id") Long id);
}
