package com.smartfirehub.role.exception;

import com.smartfirehub.global.exception.CodedApiException;
import org.springframework.http.HttpStatus;

/**
 * 저장 요청이 가리키는 역할이 이미 삭제되었을 때 던진다 — 409 + {@link #CODE}(WD-1322).
 *
 * <p>왜 필요한가: 사용자 역할 저장은 목록 전체 교체라, 화면을 연 뒤 다른 관리자가 역할을 삭제하면 옛 화면이 보낸 id 가 더는 존재하지 않는다. 그대로 저장하면
 * user_role 외래키 위반이 코드 없는 409 「연결할 항목을 찾을 수 없습니다」로 올라와 화면이 원인을 알 수 없었다. 저장 전에 존재를 확인해 이 예외로 거부하면,
 * 웹이 코드를 보고 역할 목록을 다시 불러오도록 안내할 수 있다.
 *
 * <p>message 는 화면 토스트에 그대로 실리므로 한국어로 쓰고 내부 id 는 넣지 않는다. 다른 테넌트의 역할 id 도 RLS 때문에 없는 id 와 구별되지 않아 같은
 * 응답을 받는다(존재 여부를 드러내지 않는다). 문구가 흩어지지 않도록 기본 생성자로만 만든다.
 */
public class RoleReferenceGoneException extends CodedApiException {

  /** 선택한 역할이 삭제되었음을 뜻하는 기계용 오류 코드 — 웹이 역할 목록 재조회 안내를 고르는 기준. */
  public static final String CODE = "ROLE_REFERENCE_GONE";

  /** 화면에 그대로 보이는 한국어 안내 문구(내부 id 없음). */
  public static final String MESSAGE = "선택한 역할 중 삭제된 역할이 있어 저장하지 못했습니다. 역할 목록을 다시 불러온 뒤 저장하세요.";

  public RoleReferenceGoneException() {
    super(HttpStatus.CONFLICT, CODE, MESSAGE);
  }
}
