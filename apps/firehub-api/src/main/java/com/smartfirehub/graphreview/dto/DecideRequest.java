package com.smartfirehub.graphreview.dto;

/**
 * 승인 요청 본문 — 속성 정규화 타입은 correctedValue(사람이 입력한 정정 정규화값)를 담는다. 동의어는 무시.
 *
 * <p>shownProperty 는 정정값을 입력한 사람이 본 속성 정의다(WD-1927). 지금 정의와 다르면 저장하지 않는다. 없으면 비교하지 않고, 속성 항목이 아니면
 * 무시한다.
 */
public record DecideRequest(String correctedValue, CurrentProperty shownProperty) {}
