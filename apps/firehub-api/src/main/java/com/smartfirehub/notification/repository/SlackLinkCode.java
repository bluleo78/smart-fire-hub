package com.smartfirehub.notification.repository;

import java.time.Instant;

/**
 * 진행 중인 확인 코드 한 행(WD-2017) — Slack ID 가 본인 것인지 확인하려고 그 계정으로 보낸 코드다. 원문은 저장하지 않고 해시만 둔다.
 *
 * @param id 행 id (저장 전에는 null)
 * @param userId 연결을 요청한 허브 사용자
 * @param workspaceId Slack 워크스페이스
 * @param externalUserId 코드를 받은 Slack 회원 ID
 * @param displayAddress 화면에 보일 Slack 회원 이름(없을 수 있다)
 * @param codeHash 코드의 해시
 * @param expiresAt 만료 시각
 * @param failedAttempts 지금까지의 확인 시도 횟수
 */
public record SlackLinkCode(
    Long id,
    long userId,
    long workspaceId,
    String externalUserId,
    String displayAddress,
    String codeHash,
    Instant expiresAt,
    int failedAttempts) {

  /** 코드 하나에 허용하는 확인 시도 횟수 — 6자리 코드를 무차별로 맞히지 못하게 한다. */
  public static final int MAX_ATTEMPTS = 5;
}
