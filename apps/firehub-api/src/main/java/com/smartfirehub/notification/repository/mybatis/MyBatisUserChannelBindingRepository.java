package com.smartfirehub.notification.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepository;
import com.smartfirehub.global.platformdb.mybatis.PlatformRetries;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.transaction.annotation.Transactional;

/**
 * UserChannelBindingRepository 의 MyBatis 구현(WD-709) — {@code JooqUserChannelBindingRepository} 와 같은
 * 의미.
 *
 * <p>클래스 단위 {@code @Transactional} 은 jOOQ 구현 그대로이며 지우면 안 된다 — 트랜잭션이 없으면 RLS 컨텍스트가 심기지 않아 조회가 조용히
 * 0행이 되고 INSERT 의 tenant_id DEFAULT 가 비어 실패한다.
 */
@PlatformMyBatisRepository
@Transactional
public class MyBatisUserChannelBindingRepository implements UserChannelBindingRepository {

  /** 한 Slack 계정의 ACTIVE 연결을 하나로 막는 유일 색인(V181) — 이 위반은 다시 시도하지 않는다. */
  private static final String ACTIVE_SLACK_ID_INDEX = "uk_slack_active_external_user";

  private final UserChannelBindingMapper mapper;

  public MyBatisUserChannelBindingRepository(UserChannelBindingMapper mapper) {
    this.mapper = mapper;
  }

  @Override
  public Optional<UserChannelBinding> findActive(long userId, ChannelType channelType) {
    return Optional.ofNullable(mapper.selectActive(userId, channelType.name()));
  }

  /**
   * binding upsert. workspace_id 가 있으면 유일 제약(uk_user_channel)이, NULL(EMAIL·KAKAO)이면 유일 색인
   * uk_user_channel_no_workspace(WD-2024)가 충돌 대상이라 PG 는 ON CONFLICT, Tibero 는 MERGE 로 갱신한다 — Tibero
   * MERGE 는 같은 키가 동시에 처음 들어오면 한쪽이 중복 키로 실패할 수 있어 한 번 다시 시도한다(다시 돌면 MATCHED 갱신).
   */
  @Override
  public void upsert(UserChannelBinding b) {
    if (b.workspaceId() == null) {
      PlatformRetries.runOnceOnDuplicateKey(
          () ->
              mapper.upsertWithoutWorkspace(
                  b.userId(),
                  b.channelType().name(),
                  b.externalUserId(),
                  b.displayAddress(),
                  b.accessTokenEnc(),
                  b.refreshTokenEnc(),
                  b.tokenExpiresAt(),
                  b.status(),
                  b.lastVerifiedAt(),
                  b.createdAt(),
                  b.updatedAt(),
                  OffsetDateTime.now(ZoneOffset.UTC)));
      return;
    }
    Runnable statement =
        () ->
            mapper.upsert(
                b.userId(),
                b.channelType().name(),
                b.workspaceId(),
                b.externalUserId(),
                b.displayAddress(),
                b.accessTokenEnc(),
                b.refreshTokenEnc(),
                b.tokenExpiresAt(),
                b.status(),
                b.lastVerifiedAt(),
                b.createdAt(),
                b.updatedAt(),
                OffsetDateTime.now(ZoneOffset.UTC));
    try {
      statement.run();
    } catch (DuplicateKeyException e) {
      // WD-2017: 남이 그 Slack ID 를 ACTIVE 로 쥔 것이면 다시 해도 같고, PG 는 실패한 트랜잭션에서 다시 실행하면 예외 종류가 바뀐다.
      if (String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT).contains(ACTIVE_SLACK_ID_INDEX)) {
        throw e;
      }
      statement.run();
    }
  }

  @Override
  public boolean updateTokens(
      long id,
      String expectedAccessTokenEnc,
      String accessTokenEnc,
      String refreshTokenEnc,
      Instant tokenExpiresAt) {
    return mapper.updateTokens(
            id,
            expectedAccessTokenEnc,
            accessTokenEnc,
            refreshTokenEnc,
            tokenExpiresAt,
            OffsetDateTime.now(ZoneOffset.UTC))
        > 0;
  }

  @Override
  public boolean markExpired(long id, String expectedAccessTokenEnc) {
    return mapper.markExpired(id, expectedAccessTokenEnc, OffsetDateTime.now(ZoneOffset.UTC)) > 0;
  }

  @Override
  public List<UserChannelBinding> findByUser(long userId) {
    return mapper.selectByUser(userId);
  }

  @Override
  public void revoke(long userId, ChannelType channelType, Long workspaceId) {
    mapper.revoke(userId, channelType.name(), workspaceId, OffsetDateTime.now(ZoneOffset.UTC));
  }

  @Override
  public void revokeOtherWorkspaces(long userId, ChannelType channelType, long keepWorkspaceId) {
    mapper.revokeOtherWorkspaces(
        userId, channelType.name(), keepWorkspaceId, OffsetDateTime.now(ZoneOffset.UTC));
  }

  @Override
  public List<UserChannelBinding> findAllByExternalId(String teamId, String externalUserId) {
    return mapper.selectAllByExternalId(teamId, externalUserId);
  }

  @Override
  public int revokeOthersByExternalId(long workspaceId, String externalUserId, long keepUserId) {
    return mapper.revokeOthersByExternalId(
        workspaceId, externalUserId, keepUserId, OffsetDateTime.now(ZoneOffset.UTC));
  }
}
