package com.smartfirehub.ontology.sync.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.ontology.sync.GraphSyncJob;
import java.time.OffsetDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.session.RowBounds;

/**
 * graph_sync_job MyBatis 매퍼(WD-1670). SQL 은 {@code mybatis/ontology/GraphSyncJobMapper.xml}.
 *
 * <p>문장 1:1 바인딩만 한다. 시각은 jOOQ 구현과 같이 자바에서 {@link OffsetDateTime}(UTC)으로 만들어 넘긴다 — SQL now() 로 바꾸지
 * 않는다.
 */
@PlatformMapper
public interface GraphSyncJobMapper {

  /** 다시 편집 1단계 — RUNNING 행의 세대만 올린다(상태·claim·관계 칸 유지). 갱신한 행 수 — 0이면 RUNNING 행이 없다. */
  int bumpRunningOnEnqueue(
      @Param("ontologyId") long ontologyId,
      @Param("kind") String kind,
      @Param("targetId") long targetId,
      @Param("requestedByUserId") Long requestedByUserId,
      @Param("now") OffsetDateTime now);

  /**
   * 다시 편집 2단계 — PENDING 행을 PENDING·시도 0·지금으로 되돌리고 세대를 올린다(관계 칸 유지). 갱신한 행 수 — 0이면 PENDING 행이 없다.
   */
  int resetPendingOnEnqueue(
      @Param("ontologyId") long ontologyId,
      @Param("kind") String kind,
      @Param("targetId") long targetId,
      @Param("requestedByUserId") Long requestedByUserId,
      @Param("now") OffsetDateTime now);

  /** 다시 편집 3단계 — DONE 행을 되돌리고 세대를 올리며 관계 칸을 새 값으로 덮는다. 갱신한 행 수 — 0이면 DONE 행이 없다. */
  int resetDoneOnEnqueue(
      @Param("ontologyId") long ontologyId,
      @Param("kind") String kind,
      @Param("targetId") long targetId,
      @Param("requestedByUserId") Long requestedByUserId,
      @Param("oldName") String oldName,
      @Param("subjectTypeId") Long subjectTypeId,
      @Param("objectTypeId") Long objectTypeId,
      @Param("now") OffsetDateTime now);

  /** 새 행을 만든다(PENDING·시도 0·세대 1 은 컬럼 DEFAULT). tenant_id 는 컬럼 DEFAULT 가 채운다. */
  int insert(
      @Param("ontologyId") long ontologyId,
      @Param("kind") String kind,
      @Param("targetId") long targetId,
      @Param("requestedByUserId") Long requestedByUserId,
      @Param("oldName") String oldName,
      @Param("subjectTypeId") Long subjectTypeId,
      @Param("objectTypeId") Long objectTypeId,
      @Param("now") OffsetDateTime now);

  /**
   * 집을 대상 id 를 잠그며 고른다(FOR UPDATE SKIP LOCKED). 행 제한과 {@code rowBounds} 의 관계는 XML Tibero 판 주석 참조.
   */
  List<Long> selectDueIdsForUpdate(
      @Param("now") OffsetDateTime now, @Param("batchSize") int batchSize, RowBounds rowBounds);

  /** 고른 행을 RUNNING 으로 바꾸고 집을 때의 세대를 적는다. */
  int markClaimed(
      @Param("ids") List<Long> ids,
      @Param("claimedAt") OffsetDateTime claimedAt,
      @Param("instanceId") String instanceId);

  /** id 목록의 행 조회(클레임 직후 읽기). 로컬 캐시 무효화 포함. */
  List<GraphSyncJob> findByIds(@Param("ids") List<Long> ids);

  /** 성공 1단계 — 세대가 집을 때와 같은 행을 DONE 으로. */
  int completeSameGeneration(
      @Param("id") long id,
      @Param("instanceId") String instanceId,
      @Param("now") OffsetDateTime now);

  /** 끝내기 2단계(성공·실패 공통) — 세대가 달라진 행을 PENDING·시도 0·지금으로 되돌려 다시 돌린다. */
  int requeueChangedGeneration(
      @Param("id") long id,
      @Param("instanceId") String instanceId,
      @Param("now") OffsetDateTime now);

  /** 실패 1단계 — 세대가 같은 행에 물러남(시도·다음 시도·오류)을 예약한다. */
  int failSameGeneration(
      @Param("id") long id,
      @Param("instanceId") String instanceId,
      @Param("attemptCount") int attemptCount,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt,
      @Param("error") String error,
      @Param("now") OffsetDateTime now);

  int reclaimZombies(@Param("cutoff") OffsetDateTime cutoff, @Param("now") OffsetDateTime now);

  long countStuck(@Param("attemptThreshold") int attemptThreshold);
}
