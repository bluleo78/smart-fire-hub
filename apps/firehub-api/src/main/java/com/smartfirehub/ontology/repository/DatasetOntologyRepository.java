package com.smartfirehub.ontology.repository;

import java.util.Optional;

/**
 * 데이터셋↔온톨로지 바인딩(N:1) 저장/조회. OntologyRepository와 동일한 plain-SQL DSL 패턴(codegen 비의존).
 *
 * <p>구현은 {@code JooqDatasetOntologyRepository}(jOOQ/PostgreSQL) 이다 — WD-485.
 */
public interface DatasetOntologyRepository {

  /** 데이터셋을 온톨로지에 바인딩(UPSERT) — dataset_id UNIQUE라 재바인딩 시 ontology_id/bound_by 갱신. */
  void bind(long datasetId, long ontologyId, Long userId);

  /** 데이터셋에 바인딩된 온톨로지 id 조회(없으면 empty). */
  Optional<Long> findOntologyIdByDataset(long datasetId);

  /**
   * 데이터셋의 온톨로지 연결을 지우고 지운 행 수를 돌려준다(WD-1329). 데이터셋을 삭제할 때 연결 행이 고아로 남아 온톨로지 삭제를 막는 일을 없애려는 것이다. 연결이 없으면 0.
   */
  int deleteByDataset(long datasetId);
}
