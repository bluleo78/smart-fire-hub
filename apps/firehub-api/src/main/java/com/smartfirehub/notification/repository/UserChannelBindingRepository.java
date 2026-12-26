package com.smartfirehub.notification.repository;

import com.smartfirehub.notification.ChannelType;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

/** 사용자 채널 binding CRUD. */
public interface UserChannelBindingRepository {

  /** status=ACTIVE인 binding 1건 반환. */
  Optional<UserChannelBinding> findActive(long userId, ChannelType channelType);

  /**
   * binding upsert — (user_id, channel_type, workspace_id) 충돌 시 외부 사용자 ID·표시 주소·토큰·상태 갱신, 없으면
   * INSERT.
   *
   * <p>WD-2010: 외부 사용자 ID 를 바꾸면 새 연결로 보고 created_at 도 새로 잡는다. 같은 ID 로 다시 연결하면(끊었다가 연결해도) 처음 시각을
   * 지킨다.
   *
   * <p>WD-2017: 다른 사용자가 같은 워크스페이스·Slack ID 로 ACTIVE 이면 {@code DuplicateKeyException}.
   *
   * <p>workspace_id=NULL(KAKAO·EMAIL)이면 (user_id, channel_type)당 한 행이다(V180 의
   * uk_user_channel_no_workspace, WD-2024). 충돌 시 다시 연결한 것이므로 외부 ID·표시 주소까지 새 값으로 바꾸고 id·created_at
   * 만 지킨다.
   */
  void upsert(UserChannelBinding binding);

  /**
   * 토큰 갱신 결과 저장 — access_token_enc 가 읽은 값 그대로이고 REVOKED 가 아닐 때만 바꾸며 status 를 ACTIVE 로 둔다. 갱신 중에
   * 사용자가 다시 연결했거나 해제한 연결은 덮지 않는다. TOKEN_EXPIRED 는 되살린다 — 겹친 갱신에서 진 쪽이 먼저 만료로 표시해도 성공한 갱신이 더 새 사실이기
   * 때문이다(WD-2024).
   *
   * @param id binding id
   * @param expectedAccessTokenEnc 갱신을 시작할 때 읽은 access token 암호문
   * @return 바꿨으면 true
   */
  boolean updateTokens(
      long id,
      String expectedAccessTokenEnc,
      String accessTokenEnc,
      String refreshTokenEnc,
      Instant tokenExpiresAt);

  /**
   * 만료 표시 — ACTIVE 이고 access_token_enc 가 읽은 값 그대로일 때만 TOKEN_EXPIRED 로 바꾼다(WD-2024).
   *
   * @return 바꿨으면 true
   */
  boolean markExpired(long id, String expectedAccessTokenEnc);

  /** 사용자의 모든 binding 조회 — status 무관. settings 화면에서 연동 상태 표시용. */
  List<UserChannelBinding> findByUser(long userId);

  /**
   * binding 해제 — status=REVOKED, updated_at=now() 업데이트.
   *
   * @param workspaceId null이면 workspace_id IS NULL 조건으로 처리 (KAKAO 등)
   */
  void revoke(long userId, ChannelType channelType, Long workspaceId);

  /**
   * 그 사용자·채널의 ACTIVE 연결 중 keepWorkspaceId 가 아닌 워크스페이스의 것을 REVOKED 로 바꾼다(WD-2035). 다른 워크스페이스로 다시
   * 연동했을 때 옛 연결이 뽑히지 않게 한다. ACTIVE 가 아닌 행은 그대로 둔다.
   */
  void revokeOtherWorkspaces(long userId, ChannelType channelType, long keepWorkspaceId);

  /**
   * 팀 ID + 외부 사용자 ID로 활성 binding 목록 조회 (Slack inbound 사용자 매핑용).
   *
   * <p>SLACK_WORKSPACE.team_id를 통해 워크스페이스를 특정하고, 해당 워크스페이스에 속한 ACTIVE 상태의 binding을 반환한다.
   *
   * <p>WD-2017: 같은 워크스페이스·Slack ID 의 ACTIVE 연결은 유일 색인(uk_slack_active_external_user)이 하나로 막으므로 결과는
   * 최대 한 행이다.
   *
   * @param teamId Slack 워크스페이스 team_id
   * @param externalUserId Slack 사용자 ID (U로 시작하는 Slack user id)
   * @return 활성 binding 목록(최대 한 행), 없으면 빈 목록
   */
  List<UserChannelBinding> findAllByExternalId(String teamId, String externalUserId);

  /**
   * 같은 워크스페이스·Slack ID 의 ACTIVE 연결 중 keepUserId 가 아닌 것을 REVOKED 로. 바꾼 행 수. 본인 확인을 마친 사람에게 그 Slack
   * 계정을 넘길 때 쓴다(WD-2017).
   */
  int revokeOthersByExternalId(long workspaceId, String externalUserId, long keepUserId);
}
