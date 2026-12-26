package com.smartfirehub.ontology.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.securitylevel.repository.mybatis.MyBatisDatasetVisibility.VisibilityParams;
import java.time.OffsetDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.session.RowBounds;

/**
 * 지식그래프 출처(graph_ontology_source) MyBatis 매퍼(WD-711). SQL 은 {@code
 * mybatis/ontology/GraphOntologySourceMapper.xml}. 테넌트는 정책(RLS)이 거르고 tenant_id 는 열 DEFAULT 가 채운다.
 */
@PlatformMapper
public interface GraphOntologySourceMapper {

  /**
   * (온톨로지, 데이터셋) 출처를 멱등으로 남긴다 — PG 는 ON CONFLICT DO NOTHING, Tibero 는 MERGE(NOT MATCHED 만). 바뀐 행 수.
   */
  int record(@Param("ontologyId") long ontologyId, @Param("datasetId") long datasetId);

  /** 이 온톨로지의 출처 데이터셋 id(삭제된 데이터셋 포함). */
  List<Long> selectDatasetIds(@Param("ontologyId") long ontologyId);

  /** 이 데이터셋의 출처 온톨로지 id(오름차순). */
  List<Long> selectOntologyIds(@Param("datasetId") long datasetId);

  /**
   * 읽기를 막는 출처의 수 — 보이지 않는 기존 데이터셋 출처, 그리고 {@code deletedSourceReadable} 이 false 면 삭제된 데이터셋 출처까지.
   *
   * @param vis 조회자 가시성 조각 파라미터(dataset 테이블 이름 관례)
   */
  long countUnreadable(
      @Param("ontologyId") long ontologyId,
      @Param("vis") VisibilityParams vis,
      @Param("deletedSourceReadable") boolean deletedSourceReadable);

  /**
   * 출처 기록 또는 적재 이력이 있는 데이터셋 id(오름차순). tenant_id 를 명시한다(인터페이스가 테넌트를 인자로 받는다 — 스펙 D1).
   *
   * @param chunks {@code InChunks.of(datasetIds)} — Tibero IN 목록 1000 개 상한 대응
   */
  List<Long> selectDatasetsWithGraphHistory(
      @Param("tenantId") long tenantId, @Param("chunks") List<List<Long>> chunks);

  /** 이 데이터셋의 출처 행 전부에 정리 예정을 적고 시도 횟수를 0 으로 둔다. 바뀐 행 수. */
  int requestCleanup(@Param("datasetId") long datasetId, @Param("dueAt") OffsetDateTime dueAt);

  /**
   * 주어진 데이터셋들과 온톨로지를 함께 쓰는, 정리 예정 데이터셋의 예정 행 전부를 (데이터셋, 온톨로지) 순으로 잠그고 데이터셋 id 를 행마다 돌려준다.
   *
   * @param chunks {@code InChunks.of(지운 데이터셋 id)}
   */
  List<Long> selectSharedCleanupForUpdate(@Param("chunks") List<List<Long>> chunks);

  /** 잠근 데이터셋 중 한 번 이상 시도한 예정을 dueAt 으로 다시 잡고 횟수를 0 으로 둔다. 바뀐 행 수. */
  int rescheduleTriedCleanup(
      @Param("chunks") List<List<Long>> chunks, @Param("dueAt") OffsetDateTime dueAt);

  /** 때가 된 데이터셋의 대표 행을 잠근다. 행 제한은 PG 는 LIMIT, Tibero 는 {@code rowBounds} 다. */
  List<DueCleanupRow> selectDueCleanupForUpdate(
      @Param("now") OffsetDateTime now, RowBounds rowBounds);

  /** 이 데이터셋의 예정 있는 행 전부에 시도 횟수와 다음 예정을 적는다. */
  int rescheduleCleanup(
      @Param("datasetId") long datasetId,
      @Param("attempts") int attempts,
      @Param("dueAt") OffsetDateTime dueAt);

  /** 이 데이터셋의 정리 예정 온톨로지 id(오름차순). */
  List<Long> selectCleanupOntologyIds(@Param("datasetId") long datasetId);

  /** 이 데이터셋의 정리 예정 온톨로지에서 함께 정리를 기다리는 다른 데이터셋 id(오름차순). */
  List<Long> selectOtherCleanupDatasetIds(@Param("datasetId") long datasetId);

  /** 정리 예정이 적힌 (온톨로지, 데이터셋) 행을 지운다. 지운 행 수. */
  int deleteCleaned(@Param("datasetId") long datasetId, @Param("ontologyId") long ontologyId);

  /** 잠근 대표 행 — 데이터셋과 지금까지의 시도 횟수. */
  record DueCleanupRow(long datasetId, int attempts) {}
}
