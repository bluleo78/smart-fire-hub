package com.smartfirehub.graphreview.dto;

/**
 * 근거를 잃은 검수 항목 정리 결과(WD-1764).
 *
 * @param removed 지운 항목 수
 * @param skippedReason 정리하지 않은 까닭 — 정리했으면 null
 */
public record LostEvidenceCleanupResponse(int removed, String skippedReason) {}
