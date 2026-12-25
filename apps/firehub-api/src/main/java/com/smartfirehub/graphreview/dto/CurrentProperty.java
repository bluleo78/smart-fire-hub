package com.smartfirehub.graphreview.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 속성 검수 항목이 가리키는 속성의 <b>지금</b> 정의(WD-1920 리뷰 후속). payload 의 이름·타입·단위는 등록 때 값이라 대기하는 동안 지식 모델이 바뀌면
 * 달라진다 — 승인은 지금 정의로 저장하므로 화면·확인 창·AI 요약도 이 값을 보여야 한다. unit 은 없으면 응답에서 키를 뺀다.
 *
 * <p>승인 요청의 shownProperty(사람이 본 정의)도 같은 모양이다 — 지금 정의와 비교해 다르면 저장하지 않는다(WD-1927).
 */
public record CurrentProperty(
    String name, String dataType, @JsonInclude(JsonInclude.Include.NON_NULL) String unit) {}
