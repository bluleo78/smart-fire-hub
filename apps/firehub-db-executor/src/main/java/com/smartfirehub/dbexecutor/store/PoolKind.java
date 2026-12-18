package com.smartfirehub.dbexecutor.store;

/** 풀이 어떤 계정으로 무엇을 하는지 — 백엔드 전략이 세션 초기화·읽기 전용 여부를 이 종류로 고른다. */
public enum PoolKind {
  /** 소유 계정 풀(/execute/sql·probe·load). */
  OWNER,
  /** 분석 조회용 읽기 전용 계정 풀(/execute/query). */
  READ_ONLY,
  /** Python 스크립트 읽기 슬롯 계정 풀(WD-78). */
  SLOT
}
