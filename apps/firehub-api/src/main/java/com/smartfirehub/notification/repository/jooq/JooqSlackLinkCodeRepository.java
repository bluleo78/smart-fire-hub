package com.smartfirehub.notification.repository.jooq;

import static com.smartfirehub.jooq.Tables.SLACK_LINK_CODE;
import static com.smartfirehub.jooq.Tables.SLACK_LINK_SEND;

import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.notification.repository.SlackLinkCode;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * jOOQ 기반 Slack 연결 확인 코드·보낸 기록 저장소(WD-2017).
 *
 * <p>클래스 레벨 {@code @Transactional} 은 지우면 안 된다 — 트랜잭션이 없으면 RLS 컨텍스트가 심기지 않는다. 호출자 트랜잭션이 꼭 있어야 하는
 * 메서드는 MANDATORY 로 둔다.
 */
@Repository
@ConditionalOnPostgresPlatformDb
@Transactional
class JooqSlackLinkCodeRepository implements SlackLinkCodeRepository {

  private final DSLContext dsl;
  private final PlatformLocks locks;

  JooqSlackLinkCodeRepository(DSLContext dsl, PlatformLocks locks) {
    this.dsl = dsl;
    this.locks = locks;
  }

  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public void lockSends(long tenantId) {
    locks.xactLock("slack-link-send:" + tenantId);
  }

  @Override
  public List<Instant> recentSendsByRequester(long userId, Instant since, int limit) {
    return recentSends(SLACK_LINK_SEND.USER_ID.eq(userId), since, limit);
  }

  @Override
  public List<Instant> recentSendsByRecipient(
      long workspaceId, String externalUserId, Instant since, int limit) {
    return recentSends(
        SLACK_LINK_SEND
            .WORKSPACE_ID
            .eq(workspaceId)
            .and(SLACK_LINK_SEND.EXTERNAL_USER_ID.eq(externalUserId)),
        since,
        limit);
  }

  /** 두 횟수 세기의 공통 조회 — since 뒤의 발송 시각을 최신순으로. */
  private List<Instant> recentSends(Condition who, Instant since, int limit) {
    return dsl.select(SLACK_LINK_SEND.SENT_AT)
        .from(SLACK_LINK_SEND)
        .where(who)
        .and(SLACK_LINK_SEND.SENT_AT.gt(toUtc(since)))
        .orderBy(SLACK_LINK_SEND.SENT_AT.desc())
        .limit(limit)
        .fetch(r -> r.value1().toInstant());
  }

  @Override
  public void recordSend(long userId, long workspaceId, String externalUserId, Instant sentAt) {
    dsl.insertInto(SLACK_LINK_SEND)
        .set(SLACK_LINK_SEND.USER_ID, userId)
        .set(SLACK_LINK_SEND.WORKSPACE_ID, workspaceId)
        .set(SLACK_LINK_SEND.EXTERNAL_USER_ID, externalUserId)
        .set(SLACK_LINK_SEND.SENT_AT, toUtc(sentAt))
        .execute();
  }

  @Override
  public int deleteSendsBefore(Instant cutoff) {
    return dsl.deleteFrom(SLACK_LINK_SEND)
        .where(SLACK_LINK_SEND.SENT_AT.lt(toUtc(cutoff)))
        .execute();
  }

  @Override
  public void save(SlackLinkCode code) {
    dsl.insertInto(SLACK_LINK_CODE)
        .set(SLACK_LINK_CODE.USER_ID, code.userId())
        .set(SLACK_LINK_CODE.WORKSPACE_ID, code.workspaceId())
        .set(SLACK_LINK_CODE.EXTERNAL_USER_ID, code.externalUserId())
        .set(SLACK_LINK_CODE.DISPLAY_ADDRESS, code.displayAddress())
        .set(SLACK_LINK_CODE.CODE_HASH, code.codeHash())
        .set(SLACK_LINK_CODE.EXPIRES_AT, toUtc(code.expiresAt()))
        .set(SLACK_LINK_CODE.FAILED_ATTEMPTS, 0)
        .onConflict(
            SLACK_LINK_CODE.TENANT_ID, SLACK_LINK_CODE.USER_ID, SLACK_LINK_CODE.WORKSPACE_ID)
        .doUpdate()
        .set(SLACK_LINK_CODE.EXTERNAL_USER_ID, code.externalUserId())
        .set(SLACK_LINK_CODE.DISPLAY_ADDRESS, code.displayAddress())
        .set(SLACK_LINK_CODE.CODE_HASH, code.codeHash())
        .set(SLACK_LINK_CODE.EXPIRES_AT, toUtc(code.expiresAt()))
        .set(SLACK_LINK_CODE.FAILED_ATTEMPTS, 0)
        .set(SLACK_LINK_CODE.CREATED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .execute();
  }

  @Override
  public Optional<SlackLinkCode> findUsable(long userId, long workspaceId, Instant now) {
    return dsl.selectFrom(SLACK_LINK_CODE)
        .where(usable(userId, workspaceId, now))
        .fetchOptional()
        .map(JooqSlackLinkCodeRepository::toRecord);
  }

  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public Optional<SlackLinkCode> claimAttempt(
      long userId, long workspaceId, String externalUserId, Instant now) {
    // 조건부 UPDATE 가 행을 잠그므로 동시 시도는 줄을 서고, RETURNING 으로 올린 뒤의 값을 바로 받는다.
    return dsl.update(SLACK_LINK_CODE)
        .set(SLACK_LINK_CODE.FAILED_ATTEMPTS, SLACK_LINK_CODE.FAILED_ATTEMPTS.plus(1))
        .where(
            usable(userId, workspaceId, now)
                .and(SLACK_LINK_CODE.EXTERNAL_USER_ID.eq(externalUserId)))
        .returning()
        .fetchOptional()
        .map(JooqSlackLinkCodeRepository::toRecord);
  }

  @Override
  public boolean delete(long id) {
    return dsl.deleteFrom(SLACK_LINK_CODE).where(SLACK_LINK_CODE.ID.eq(id)).execute() > 0;
  }

  @Override
  public int deleteByUser(long userId) {
    return dsl.deleteFrom(SLACK_LINK_CODE).where(SLACK_LINK_CODE.USER_ID.eq(userId)).execute();
  }

  /** 쓸 수 있는 코드의 조건 — 만료 전이고 시도 횟수가 남았다. */
  private static Condition usable(long userId, long workspaceId, Instant now) {
    return SLACK_LINK_CODE
        .USER_ID
        .eq(userId)
        .and(SLACK_LINK_CODE.WORKSPACE_ID.eq(workspaceId))
        .and(SLACK_LINK_CODE.EXPIRES_AT.gt(toUtc(now)))
        .and(SLACK_LINK_CODE.FAILED_ATTEMPTS.lt(SlackLinkCode.MAX_ATTEMPTS));
  }

  private static SlackLinkCode toRecord(
      com.smartfirehub.jooq.tables.records.SlackLinkCodeRecord r) {
    return new SlackLinkCode(
        r.getId(),
        r.getUserId(),
        r.getWorkspaceId(),
        r.getExternalUserId(),
        r.getDisplayAddress(),
        r.getCodeHash(),
        r.getExpiresAt().toInstant(),
        r.getFailedAttempts());
  }

  private static OffsetDateTime toUtc(Instant instant) {
    return OffsetDateTime.ofInstant(instant, ZoneOffset.UTC);
  }
}
