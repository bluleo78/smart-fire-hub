package com.smartfirehub.dataimport.dto;

/**
 * 임포트 검증 오류 한 건.
 *
 * @param columnName 내부 컬럼명 — AI 도구·감사 기록이 컬럼을 식별한다
 * @param columnLabel 사용자에게 보일 라벨(표시명 기준, WD-1983) — 저장 시점의 이름을 남긴다
 */
public record ValidationErrorDetail(
    int rowNumber, String columnName, String columnLabel, String value, String error) {}
