package com.smartfirehub.graphreview.exception;

import com.smartfirehub.global.exception.CodedApiException;
import org.springframework.http.HttpStatus;

/**
 * 속성 정규화 승인에서 사람이 본 정의와 지금 정의가 다를 때 던진다 — 409 + {@link #CODE}(WD-1935).
 *
 * <p>왜 코드가 필요한가: message 는 화면 토스트용이라 지금 정의(이름·타입·단위)를 담는다. AI 챗의 승인 도구가 이 문구를 그대로 받으면, 사람이 새 정의를 보지
 * 않은 채 AI 가 그 정의에 맞춘 값으로 다시 승인할 수 있다. 도구는 이 코드로 이 409 만 가려내 정의를 뺀 「목록을 다시 조회하라」 안내로 바꾼다.
 */
public class ReviewPropertyChangedException extends CodedApiException {

  /** 속성 정의가 바뀌어 저장하지 않았음을 뜻하는 기계용 오류 코드 — ai-agent 가 같은 값으로 판정한다. */
  public static final String CODE = "REVIEW_PROPERTY_CHANGED";

  /** message 는 지금 정의를 담아야 해서 던지는 쪽(ReviewItemService)이 조립한다. */
  public ReviewPropertyChangedException(String message) {
    super(HttpStatus.CONFLICT, CODE, message);
  }
}
