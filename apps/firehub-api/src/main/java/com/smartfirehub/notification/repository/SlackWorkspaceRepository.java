package com.smartfirehub.notification.repository;

import java.util.Optional;

/** Slack 워크스페이스(봇 토큰) 조회. Stage 2/3에서 OAuth 설치 로직 확장. */
public interface SlackWorkspaceRepository {
  Optional<SlackWorkspace> findByTeamId(String teamId);

  /**
   * 워크스페이스 ID로 활성(revoked_at IS NULL) 단건 조회. 끊긴 워크스페이스의 봇 토큰을 다시 쓰지 않도록 폐기분은 돌려주지 않는다 (WD-2035).
   *
   * @param id slack_workspace.id (PK)
   * @return 활성 워크스페이스 (없거나 폐기됐으면 empty)
   */
  Optional<SlackWorkspace> findActiveById(long id);

  /**
   * 봇 토큰이 읽은 값 그대로이고 아직 활성일 때만 끊김(revoked_at=now)으로 표시한다(WD-2035). 발송 중에 관리자가 재설치했으면 옛 토큰의 실패가 새
   * 토큰을 폐기하지 않는다.
   *
   * @param id slack_workspace.id (PK)
   * @param expectedBotTokenEnc 발송에 쓰려고 읽은 봇 토큰 암호문
   * @return 바꿨으면 true
   */
  boolean markRevokedIfTokenUnchanged(long id, String expectedBotTokenEnc);

  /**
   * 활성 상태(revoked_at IS NULL)인 워크스페이스 중 하나를 반환.
   *
   * <p>현재 단계에서는 단일 워크스페이스 설치 모델이므로 가장 최근에 설치된 활성 워크스페이스 1건을 반환한다. /settings/channels 페이지에서 SLACK 채널
   * 카드가 "사용자 ID 매핑 UI"를 노출할지 결정하기 위해 사용된다.
   *
   * @return 활성 워크스페이스 (없으면 empty)
   */
  Optional<SlackWorkspace> findFirstActive();

  /**
   * OAuth 설치 완료 시 워크스페이스 upsert.
   *
   * <p>team_id 충돌 시 team_name, bot_user_id, bot_token_enc, installed_by_user_id, revoked_at을 갱신하여
   * 재설치(re-install) 흐름을 지원한다.
   *
   * @param teamId Slack 팀(워크스페이스) ID
   * @param teamName 팀 이름
   * @param botUserId 봇 사용자 ID
   * @param botTokenEnc AES-256-GCM으로 암호화된 봇 토큰
   * @param installedByUserId 설치한 관리자 사용자 ID
   * @return 생성 또는 갱신된 레코드의 PK id
   */
  long upsertFromOAuth(
      String teamId, String teamName, String botUserId, String botTokenEnc, Long installedByUserId);

  /**
   * 워크스페이스 취소(revoke).
   *
   * <p>V51 마이그레이션에는 status 컬럼 없이 revoked_at 타임스탬프 방식으로 관리하므로 revoked_at=NOW() 설정.
   *
   * @param teamId revoke할 팀 ID
   */
  void revoke(String teamId);

  record SlackWorkspace(
      long id,
      String teamId,
      String teamName,
      String botUserId,
      String botTokenEnc,
      String signingSecretEnc,
      String previousSigningSecretEnc,
      java.time.Instant previousSigningSecretExpiresAt,
      Long installedByUserId) {}
}
