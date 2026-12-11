package com.smartfirehub.user.exception;

import com.smartfirehub.global.exception.CodedApiException;
import org.springframework.http.HttpStatus;

/**
 * 정지된 워크스페이스에 웹 경로로 멤버를 추가하려 할 때 — 409 + {@link #CODE}(WD-1417).
 *
 * <p>정지된 테넌트에는 멤버가 들어갈 수 없는데 조용히 붙이면 정지 직전 요청과 겹칠 때 정지된 테넌트에 멤버십이 남는다. 워크스페이스 관리자는 정지를 풀 수 없어(플랫폼
 * 운영자 전용) 안내 문구가 운영자 문의를 가리킨다. 응답은 공용 {@link CodedApiException} 처리기가 만든다.
 */
public class TenantSuspendedForWebMemberAddException extends CodedApiException {
  /** 정지된 테넌트를 뜻하는 기계용 오류 코드(운영자 콘솔 경로와 같은 코드). */
  public static final String CODE = "TENANT_SUSPENDED";

  /** 웹 멤버 추가 거부 문구 — 사용자가 할 일(플랫폼 운영자 문의)까지 적는다. */
  public static final String MESSAGE = "정지된 워크스페이스에는 멤버를 추가할 수 없습니다. 플랫폼 운영자에게 문의하세요";

  public TenantSuspendedForWebMemberAddException() {
    super(HttpStatus.CONFLICT, CODE, MESSAGE);
  }
}
