package com.smartfirehub.ontology.sync;

/**
 * 그래프 반영 작업의 종류(WD-1673). {@code graph_sync_job.kind} 값과 1:1 이다.
 *
 * <p>같은 아웃박스·워커 위에 대상이 다른 두 가지 일을 얹기 위해 구분한다 — 엔티티 타입(노드 라벨·속성 정리)과 관계(간선 이름 변경·삭제).
 */
public enum GraphSyncKind {
  /** 엔티티 타입 삭제·이름 바꾸기에 따른 노드 반영(WD-1670). 기존 행의 기본값. */
  ENTITY_TYPE,
  /** 관계 수정(이름 변경)·삭제에 따른 간선 반영(WD-1673). */
  RELATION
}
