package com.smartfirehub.graphreview.dto;

import java.util.List;

/**
 * 근거를 잃은 검수 항목 정리 요청(WD-1764) — ai-agent 가 적재를 빠짐없이 끝낸 뒤 부른다.
 *
 * @param datasetId 적재한 데이터셋
 * @param chunkIds 적재를 시작할 때 읽은 청크 id 전부(문서가 없으면 빈 목록)
 */
public record LostEvidenceCleanupRequest(Long datasetId, List<Long> chunkIds) {}
