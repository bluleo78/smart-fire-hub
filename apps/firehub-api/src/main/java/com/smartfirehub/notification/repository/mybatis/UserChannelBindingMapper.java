package com.smartfirehub.notification.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.notification.repository.UserChannelBinding;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;

/**
 * user_channel_binding MyBatis 매퍼(WD-709). SQL 은 {@code
 * mybatis/notification/UserChannelBindingMapper.xml}. 테넌트는 정책(RLS)이 맡는다 — tenant_id 는 INSERT
 * 값·WHERE 술어로 쓰지 않는다(열 DEFAULT 가 채운다). 토큰은 암호문 그대로 통과시키고 로그에 남기지 않는다.
 */
@PlatformMapper
public interface UserChannelBindingMapper {

  /** status=ACTIVE 인 binding 중 가장 최근 1건 — 없으면 null. */
  UserChannelBinding selectActive(
      @Param("userId") long userId, @Param("channelType") String channelType);

  /** 사용자의 모든 binding(status 무관) — 채널 종류, 최근 생성 순. */
  List<UserChannelBinding> selectByUser(@Param("userId") long userId);

  /**
   * workspace_id 가 있는 binding 의 upsert(PG ON CONFLICT ON CONSTRAINT uk_user_channel, Tibero MERGE).
   * 충돌 시 외부 사용자 ID·표시 주소·토큰·만료·상태·검증 시각·updated_at 을 갱신하고, 외부 사용자 ID 가 바뀌면 created_at 도 새로 잡는다.
   */
  int upsert(
      @Param("userId") long userId,
      @Param("channelType") String channelType,
      @Param("workspaceId") Long workspaceId,
      @Param("externalUserId") String externalUserId,
      @Param("displayAddress") String displayAddress,
      @Param("accessTokenEnc") String accessTokenEnc,
      @Param("refreshTokenEnc") String refreshTokenEnc,
      @Param("tokenExpiresAt") Instant tokenExpiresAt,
      @Param("status") String status,
      @Param("lastVerifiedAt") Instant lastVerifiedAt,
      @Param("createdAt") Instant createdAt,
      @Param("updatedAt") Instant updatedAt,
      @Param("now") OffsetDateTime now);

  /**
   * workspace_id 가 NULL 인 binding 의 upsert(PG ON CONFLICT 부분 색인 추론, Tibero MERGE). (user, channel)당
   * 한 행이며 충돌 시 id·created_at 만 지키고 나머지를 바꾼다(WD-2024).
   */
  int upsertWithoutWorkspace(
      @Param("userId") long userId,
      @Param("channelType") String channelType,
      @Param("externalUserId") String externalUserId,
      @Param("displayAddress") String displayAddress,
      @Param("accessTokenEnc") String accessTokenEnc,
      @Param("refreshTokenEnc") String refreshTokenEnc,
      @Param("tokenExpiresAt") Instant tokenExpiresAt,
      @Param("status") String status,
      @Param("lastVerifiedAt") Instant lastVerifiedAt,
      @Param("createdAt") Instant createdAt,
      @Param("updatedAt") Instant updatedAt,
      @Param("now") OffsetDateTime now);

  /** REVOKED 가 아니고 access_token_enc 가 그대로인 행의 토큰·만료·updated_at 을 갱신하고 ACTIVE 로 둔다. 바뀐 행 수를 돌려준다. */
  int updateTokens(
      @Param("id") long id,
      @Param("expectedAccessTokenEnc") String expectedAccessTokenEnc,
      @Param("accessTokenEnc") String accessTokenEnc,
      @Param("refreshTokenEnc") String refreshTokenEnc,
      @Param("tokenExpiresAt") Instant tokenExpiresAt,
      @Param("now") OffsetDateTime now);

  /** ACTIVE 이고 access_token_enc 가 그대로인 행을 TOKEN_EXPIRED 로. 바뀐 행 수를 돌려준다. */
  int markExpired(
      @Param("id") long id,
      @Param("expectedAccessTokenEnc") String expectedAccessTokenEnc,
      @Param("now") OffsetDateTime now);

  /** status=REVOKED, updated_at=now. workspaceId 가 null 이면 workspace_id IS NULL 행만. */
  int revoke(
      @Param("userId") long userId,
      @Param("channelType") String channelType,
      @Param("workspaceId") Long workspaceId,
      @Param("now") OffsetDateTime now);

  /** 사용자·채널의 ACTIVE 행 중 workspace_id 가 keepWorkspaceId 가 아닌 것을 REVOKED, updated_at=now. */
  int revokeOtherWorkspaces(
      @Param("userId") long userId,
      @Param("channelType") String channelType,
      @Param("keepWorkspaceId") long keepWorkspaceId,
      @Param("now") OffsetDateTime now);

  /** 같은 워크스페이스·Slack ID 의 ACTIVE SLACK binding 중 keepUserId 것이 아닌 행을 REVOKED 로. 바뀐 행 수를 돌려준다. */
  int revokeOthersByExternalId(
      @Param("workspaceId") long workspaceId,
      @Param("externalUserId") String externalUserId,
      @Param("keepUserId") long keepUserId,
      @Param("now") OffsetDateTime now);

  /** team_id 의 워크스페이스에 속한 ACTIVE SLACK binding — 유일 색인(V181)이 있어 최대 한 행. */
  List<UserChannelBinding> selectAllByExternalId(
      @Param("teamId") String teamId, @Param("externalUserId") String externalUserId);
}
