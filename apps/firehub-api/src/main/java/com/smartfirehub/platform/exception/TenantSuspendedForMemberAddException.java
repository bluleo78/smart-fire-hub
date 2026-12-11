package com.smartfirehub.platform.exception;

import com.smartfirehub.global.exception.CodedApiException;
import org.springframework.http.HttpStatus;

/**
 * 정지된 테넌트에 멤버를 추가하려 할 때의 409 {@code TENANT_SUSPENDED}(WD-1326).
 *
 * <p>트랜잭션 밖 사전 확인(PlatformTenantMemberService)과 트랜잭션 안 잠금 재판단(PlatformTenantMemberAddTransaction)이
 * 같은 코드·문구를 쓰도록 예외 하나로 정의한다.
 */
public class TenantSuspendedForMemberAddException extends CodedApiException {

  public TenantSuspendedForMemberAddException() {
    super(HttpStatus.CONFLICT, "TENANT_SUSPENDED", "정지된 테넌트에는 멤버를 추가할 수 없습니다. 먼저 재개하세요");
  }
}
