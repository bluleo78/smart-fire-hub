package com.smartfirehub.notification.repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

/**
 * Slack 연결 확인 코드(slack_link_code)와 보낸 기록(slack_link_send) 저장소(WD-2017). 두 표 모두 테넌트 정책(RLS) 대상이라 현재
 * 테넌트의 행만 보인다.
 */
public interface SlackLinkCodeRepository {

  /** 이 테넌트의 발송 횟수 세기를 줄 세운다 — 동시 요청이 같은 횟수를 읽고 상한을 넘겨 보내지 못하게 한다. 트랜잭션 안에서만 부른다(잠금은 끝날 때 풀린다). */
  void lockSends(long tenantId);

  /** since 뒤에 이 사용자가 요청한 발송 시각, 최신순 최대 limit 개. */
  List<Instant> recentSendsByRequester(long userId, Instant since, int limit);

  /** since 뒤에 이 Slack 계정이 받은 발송 시각, 최신순 최대 limit 개(요청한 사람 무관). */
  List<Instant> recentSendsByRecipient(
      long workspaceId, String externalUserId, Instant since, int limit);

  /** 발송 한 건을 기록한다. */
  void recordSend(long userId, long workspaceId, String externalUserId, Instant sentAt);

  /** cutoff 보다 오래된 발송 기록을 지우고 지운 행 수를 돌려준다. */
  int deleteSendsBefore(Instant cutoff);

  /** (사용자, 워크스페이스)당 한 행 — 있으면 모두 덮고 failed_attempts 를 0 으로. code 의 id·failedAttempts 는 쓰지 않는다. */
  void save(SlackLinkCode code);

  /** 만료 전이고 failed_attempts < 5 인 코드(설정 화면용). */
  Optional<SlackLinkCode> findUsable(long userId, long workspaceId, Instant now);

  /**
   * 쓸 수 있고 external_user_id 가 같은 코드의 failed_attempts 를 1 올리고 올린 뒤의 행을 준다. 없으면 empty. 코드를 비교하기 전에
   * 시도를 먼저 세어야 동시 요청이 5번을 넘겨 맞혀 보지 못한다. 트랜잭션 안에서만 부른다.
   */
  Optional<SlackLinkCode> claimAttempt(
      long userId, long workspaceId, String externalUserId, Instant now);

  /** 코드를 지운다 — 지웠으면 true(이미 없으면 false 라 한 번만 쓰인다). */
  boolean delete(long id);

  /** 이 사용자의 코드를 워크스페이스와 상관없이 모두 지우고 지운 행 수를 돌려준다 — Slack 연결을 해제할 때 쓴다. */
  int deleteByUser(long userId);
}
