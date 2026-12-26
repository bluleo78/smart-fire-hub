package com.smartfirehub.notification.repository.jooq;

import static com.smartfirehub.jooq.Tables.SLACK_WORKSPACE;
import static com.smartfirehub.jooq.Tables.USER_CHANNEL_BINDING;

import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * jOOQ 기반 user_channel_binding CRUD 구현.
 *
 * <p>findActive: status=ACTIVE인 binding을 1건 반환. upsert: ON CONFLICT ON CONSTRAINT uk_user_channel 시
 * 토큰·상태 갱신(workspace NULL 은 uk_user_channel_no_workspace 충돌). updateTokens·markExpired: 조건부 UPDATE.
 * findByUser: 사용자의 모든 binding 반환 (settings 화면용). revoke: status=REVOKED 업데이트.
 *
 * <p><b>클래스 레벨 {@code @Transactional} 이 왜 필요한가</b> — {@link
 * com.smartfirehub.global.tenant.TenantAwareTransactionManager} 의 "리포지토리에 클래스 레벨
 * {@code @Transactional} 이 왜 필요한가" 문단 참조. 요약: GUC 는 트랜잭션이 열리는 순간에만 심기고, 컨텍스트 공급은 여전히 호출자 책임이다.
 */
@Repository
@ConditionalOnPostgresPlatformDb
@Transactional
class JooqUserChannelBindingRepository implements UserChannelBindingRepository {

  private final DSLContext dsl;

  JooqUserChannelBindingRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  @Override
  public Optional<UserChannelBinding> findActive(long userId, ChannelType channelType) {
    return dsl.selectFrom(USER_CHANNEL_BINDING)
        .where(USER_CHANNEL_BINDING.USER_ID.eq(userId))
        .and(USER_CHANNEL_BINDING.CHANNEL_TYPE.eq(channelType.name()))
        .and(USER_CHANNEL_BINDING.STATUS.eq("ACTIVE"))
        .orderBy(USER_CHANNEL_BINDING.CREATED_AT.desc())
        .limit(1)
        .fetchOptional()
        .map(this::toRecord);
  }

  @Override
  public void upsert(UserChannelBinding binding) {
    if (binding.workspaceId() == null) {
      upsertWithoutWorkspace(binding);
      return;
    }
    // ON CONFLICT ON CONSTRAINT uk_user_channel(V52) — 여기는 workspace_id 가 있는 행만 온다
    // (NULL 인 행은 위 분기에서 V180 색인으로 처리)
    // 충돌 시 Slack ID·표시 주소·토큰·상태·만료시각·updated_at 갱신
    dsl.insertInto(USER_CHANNEL_BINDING)
        .set(USER_CHANNEL_BINDING.USER_ID, binding.userId())
        .set(USER_CHANNEL_BINDING.CHANNEL_TYPE, binding.channelType().name())
        .set(USER_CHANNEL_BINDING.WORKSPACE_ID, binding.workspaceId())
        .set(USER_CHANNEL_BINDING.EXTERNAL_USER_ID, binding.externalUserId())
        .set(USER_CHANNEL_BINDING.DISPLAY_ADDRESS, binding.displayAddress())
        .set(USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC, binding.accessTokenEnc())
        .set(USER_CHANNEL_BINDING.REFRESH_TOKEN_ENC, binding.refreshTokenEnc())
        .set(
            USER_CHANNEL_BINDING.TOKEN_EXPIRES_AT,
            binding.tokenExpiresAt() == null
                ? null
                : OffsetDateTime.ofInstant(binding.tokenExpiresAt(), java.time.ZoneOffset.UTC))
        .set(USER_CHANNEL_BINDING.STATUS, binding.status())
        .set(
            USER_CHANNEL_BINDING.LAST_VERIFIED_AT,
            binding.lastVerifiedAt() == null
                ? null
                : OffsetDateTime.ofInstant(binding.lastVerifiedAt(), java.time.ZoneOffset.UTC))
        .set(
            USER_CHANNEL_BINDING.CREATED_AT,
            OffsetDateTime.ofInstant(binding.createdAt(), java.time.ZoneOffset.UTC))
        .set(
            USER_CHANNEL_BINDING.UPDATED_AT,
            OffsetDateTime.ofInstant(binding.updatedAt(), java.time.ZoneOffset.UTC))
        .onConflictOnConstraint(org.jooq.impl.DSL.name("uk_user_channel"))
        .doUpdate()
        // WD-2010: 다른 Slack ID 로 바꾸면 새 연결이므로 연결 시각도 새로 잡는다. 오른쪽의 열 값은 갱신 전 값이다.
        .set(
            USER_CHANNEL_BINDING.CREATED_AT,
            DSL.when(
                    USER_CHANNEL_BINDING.EXTERNAL_USER_ID.eq(binding.externalUserId()),
                    USER_CHANNEL_BINDING.CREATED_AT)
                .otherwise(OffsetDateTime.ofInstant(binding.createdAt(), java.time.ZoneOffset.UTC)))
        .set(USER_CHANNEL_BINDING.EXTERNAL_USER_ID, binding.externalUserId())
        .set(USER_CHANNEL_BINDING.DISPLAY_ADDRESS, binding.displayAddress())
        .set(USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC, binding.accessTokenEnc())
        .set(USER_CHANNEL_BINDING.REFRESH_TOKEN_ENC, binding.refreshTokenEnc())
        .set(
            USER_CHANNEL_BINDING.TOKEN_EXPIRES_AT,
            binding.tokenExpiresAt() == null
                ? null
                : OffsetDateTime.ofInstant(binding.tokenExpiresAt(), java.time.ZoneOffset.UTC))
        .set(USER_CHANNEL_BINDING.STATUS, binding.status())
        .set(
            USER_CHANNEL_BINDING.LAST_VERIFIED_AT,
            binding.lastVerifiedAt() == null
                ? null
                : OffsetDateTime.ofInstant(binding.lastVerifiedAt(), java.time.ZoneOffset.UTC))
        .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
        .execute();
  }

  /**
   * workspace 가 없는 binding 의 upsert — uk_user_channel 은 NULL 을 서로 다른 값으로 보므로 부분 색인
   * uk_user_channel_no_workspace 를 충돌 대상으로 추론한다(WD-2024). 충돌은 다시 연결한 것이라 id·created_at 밖의 값을 모두
   * 바꾼다.
   */
  private void upsertWithoutWorkspace(UserChannelBinding binding) {
    dsl.insertInto(USER_CHANNEL_BINDING)
        .set(USER_CHANNEL_BINDING.USER_ID, binding.userId())
        .set(USER_CHANNEL_BINDING.CHANNEL_TYPE, binding.channelType().name())
        .set(USER_CHANNEL_BINDING.EXTERNAL_USER_ID, binding.externalUserId())
        .set(USER_CHANNEL_BINDING.DISPLAY_ADDRESS, binding.displayAddress())
        .set(USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC, binding.accessTokenEnc())
        .set(USER_CHANNEL_BINDING.REFRESH_TOKEN_ENC, binding.refreshTokenEnc())
        .set(USER_CHANNEL_BINDING.TOKEN_EXPIRES_AT, toUtc(binding.tokenExpiresAt()))
        .set(USER_CHANNEL_BINDING.STATUS, binding.status())
        .set(USER_CHANNEL_BINDING.LAST_VERIFIED_AT, toUtc(binding.lastVerifiedAt()))
        .set(USER_CHANNEL_BINDING.CREATED_AT, toUtc(binding.createdAt()))
        .set(USER_CHANNEL_BINDING.UPDATED_AT, toUtc(binding.updatedAt()))
        .onConflict(
            USER_CHANNEL_BINDING.TENANT_ID,
            USER_CHANNEL_BINDING.USER_ID,
            USER_CHANNEL_BINDING.CHANNEL_TYPE)
        .where(USER_CHANNEL_BINDING.WORKSPACE_ID.isNull())
        .doUpdate()
        // 충돌 갱신은 삽입하려던 값(EXCLUDED)을 그대로 쓴다 — 값 목록을 두 벌 두지 않는다.
        .set(
            USER_CHANNEL_BINDING.EXTERNAL_USER_ID,
            DSL.excluded(USER_CHANNEL_BINDING.EXTERNAL_USER_ID))
        .set(
            USER_CHANNEL_BINDING.DISPLAY_ADDRESS,
            DSL.excluded(USER_CHANNEL_BINDING.DISPLAY_ADDRESS))
        .set(
            USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC,
            DSL.excluded(USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC))
        .set(
            USER_CHANNEL_BINDING.REFRESH_TOKEN_ENC,
            DSL.excluded(USER_CHANNEL_BINDING.REFRESH_TOKEN_ENC))
        .set(
            USER_CHANNEL_BINDING.TOKEN_EXPIRES_AT,
            DSL.excluded(USER_CHANNEL_BINDING.TOKEN_EXPIRES_AT))
        .set(USER_CHANNEL_BINDING.STATUS, DSL.excluded(USER_CHANNEL_BINDING.STATUS))
        .set(
            USER_CHANNEL_BINDING.LAST_VERIFIED_AT,
            DSL.excluded(USER_CHANNEL_BINDING.LAST_VERIFIED_AT))
        .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
        .execute();
  }

  @Override
  public boolean updateTokens(
      long id,
      String expectedAccessTokenEnc,
      String accessTokenEnc,
      String refreshTokenEnc,
      Instant tokenExpiresAt) {
    return dsl.update(USER_CHANNEL_BINDING)
            .set(USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC, accessTokenEnc)
            .set(USER_CHANNEL_BINDING.REFRESH_TOKEN_ENC, refreshTokenEnc)
            .set(USER_CHANNEL_BINDING.TOKEN_EXPIRES_AT, toUtc(tokenExpiresAt))
            .set(USER_CHANNEL_BINDING.STATUS, "ACTIVE")
            .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
            .where(
                unchanged(id, expectedAccessTokenEnc)
                    .and(USER_CHANNEL_BINDING.STATUS.ne("REVOKED")))
            .execute()
        > 0;
  }

  @Override
  public boolean markExpired(long id, String expectedAccessTokenEnc) {
    return dsl.update(USER_CHANNEL_BINDING)
            .set(USER_CHANNEL_BINDING.STATUS, "TOKEN_EXPIRED")
            .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
            .where(
                unchanged(id, expectedAccessTokenEnc).and(USER_CHANNEL_BINDING.STATUS.eq("ACTIVE")))
            .execute()
        > 0;
  }

  /** 조건부 UPDATE 공통 술어 — 그 행의 access token 이 읽은 값 그대로일 때만(상태 조건은 호출자가 더한다). */
  private static Condition unchanged(long id, String expectedAccessTokenEnc) {
    return USER_CHANNEL_BINDING
        .ID
        .eq(id)
        .and(USER_CHANNEL_BINDING.ACCESS_TOKEN_ENC.eq(expectedAccessTokenEnc));
  }

  /** Instant → UTC OffsetDateTime(null 은 그대로). */
  private static OffsetDateTime toUtc(Instant instant) {
    return instant == null ? null : OffsetDateTime.ofInstant(instant, java.time.ZoneOffset.UTC);
  }

  @Override
  public List<UserChannelBinding> findByUser(long userId) {
    return dsl.selectFrom(USER_CHANNEL_BINDING)
        .where(USER_CHANNEL_BINDING.USER_ID.eq(userId))
        .orderBy(USER_CHANNEL_BINDING.CHANNEL_TYPE, USER_CHANNEL_BINDING.CREATED_AT.desc())
        .fetch()
        .map(this::toRecord);
  }

  @Override
  public void revoke(long userId, ChannelType channelType, Long workspaceId) {
    // workspaceId null이면 workspace_id IS NULL 조건, 있으면 = 조건
    var condition =
        USER_CHANNEL_BINDING
            .USER_ID
            .eq(userId)
            .and(USER_CHANNEL_BINDING.CHANNEL_TYPE.eq(channelType.name()));
    condition =
        workspaceId == null
            ? condition.and(USER_CHANNEL_BINDING.WORKSPACE_ID.isNull())
            : condition.and(USER_CHANNEL_BINDING.WORKSPACE_ID.eq(workspaceId));

    dsl.update(USER_CHANNEL_BINDING)
        .set(USER_CHANNEL_BINDING.STATUS, "REVOKED")
        .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
        .where(condition)
        .execute();
  }

  @Override
  public void revokeOtherWorkspaces(long userId, ChannelType channelType, long keepWorkspaceId) {
    // ACTIVE 행만 — 이미 만료·해제된 행의 상태는 바꾸지 않는다
    dsl.update(USER_CHANNEL_BINDING)
        .set(USER_CHANNEL_BINDING.STATUS, "REVOKED")
        .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
        .where(USER_CHANNEL_BINDING.USER_ID.eq(userId))
        .and(USER_CHANNEL_BINDING.CHANNEL_TYPE.eq(channelType.name()))
        .and(USER_CHANNEL_BINDING.STATUS.eq("ACTIVE"))
        .and(USER_CHANNEL_BINDING.WORKSPACE_ID.ne(keepWorkspaceId))
        .execute();
  }

  @Override
  public List<UserChannelBinding> findAllByExternalId(String teamId, String externalUserId) {
    // SLACK_WORKSPACE JOIN으로 team_id 기준 워크스페이스 특정 후 외부 사용자 ID 매핑
    return dsl
        .select(USER_CHANNEL_BINDING.fields())
        .from(USER_CHANNEL_BINDING)
        .join(SLACK_WORKSPACE)
        .on(SLACK_WORKSPACE.ID.eq(USER_CHANNEL_BINDING.WORKSPACE_ID))
        .where(SLACK_WORKSPACE.TEAM_ID.eq(teamId))
        .and(USER_CHANNEL_BINDING.CHANNEL_TYPE.eq("SLACK"))
        .and(USER_CHANNEL_BINDING.EXTERNAL_USER_ID.eq(externalUserId))
        .and(USER_CHANNEL_BINDING.STATUS.eq("ACTIVE"))
        .orderBy(USER_CHANNEL_BINDING.CREATED_AT.asc(), USER_CHANNEL_BINDING.ID.asc())
        .fetchInto(com.smartfirehub.jooq.tables.records.UserChannelBindingRecord.class)
        .stream()
        .map(this::toRecord)
        .toList();
  }

  @Override
  public int revokeOthersByExternalId(long workspaceId, String externalUserId, long keepUserId) {
    return dsl.update(USER_CHANNEL_BINDING)
        .set(USER_CHANNEL_BINDING.STATUS, "REVOKED")
        .set(USER_CHANNEL_BINDING.UPDATED_AT, OffsetDateTime.now(java.time.ZoneOffset.UTC))
        .where(USER_CHANNEL_BINDING.WORKSPACE_ID.eq(workspaceId))
        .and(USER_CHANNEL_BINDING.CHANNEL_TYPE.eq("SLACK"))
        .and(USER_CHANNEL_BINDING.EXTERNAL_USER_ID.eq(externalUserId))
        .and(USER_CHANNEL_BINDING.STATUS.eq("ACTIVE"))
        .and(USER_CHANNEL_BINDING.USER_ID.ne(keepUserId))
        .execute();
  }

  /** jOOQ record → UserChannelBinding 도메인 객체 변환. */
  private UserChannelBinding toRecord(
      com.smartfirehub.jooq.tables.records.UserChannelBindingRecord r) {
    return new UserChannelBinding(
        r.getId(),
        r.getUserId(),
        ChannelType.valueOf(r.getChannelType()),
        r.getWorkspaceId(),
        r.getExternalUserId(),
        r.getDisplayAddress(),
        r.getAccessTokenEnc(),
        r.getRefreshTokenEnc(),
        r.getTokenExpiresAt() == null ? null : r.getTokenExpiresAt().toInstant(),
        r.getStatus(),
        r.getLastVerifiedAt() == null ? null : r.getLastVerifiedAt().toInstant(),
        r.getCreatedAt().toInstant(),
        r.getUpdatedAt().toInstant());
  }
}
