package com.smartfirehub.ontology.repository;

import java.util.List;

/**
 * 그래프 정리를 위해 집은 일 한 건(WD-2041) — 삭제한 데이터셋과, 그 데이터셋의 내용이 쓰였을 수 있는 온톨로지(오름차순) 전부. 정리는 온톨로지마다 확인되므로 출처
 * 행도 온톨로지 단위로 지운다.
 *
 * @param otherDeletedDatasetIds 같은 온톨로지에서 함께 정리를 기다리는 다른 삭제 데이터셋(오름차순) — ai-agent 가 이것들을 살아 있는 출처로
 *     보면, 함께 쓰던 표를 모두 지운 노드가 서로 때문에 영영 남는다
 */
public record GraphCleanupTarget(
    long datasetId, List<Long> ontologyIds, List<Long> otherDeletedDatasetIds) {}
