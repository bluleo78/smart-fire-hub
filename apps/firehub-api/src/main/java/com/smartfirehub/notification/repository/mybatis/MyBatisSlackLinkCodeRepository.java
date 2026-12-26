package com.smartfirehub.notification.repository.mybatis;

import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepository;
import com.smartfirehub.global.platformdb.mybatis.PlatformRetries;
import com.smartfirehub.notification.repository.SlackLinkCode;
import com.smartfirehub.notification.repository.SlackLinkCodeRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * SlackLinkCodeRepository 의 MyBatis 구현(WD-2017) — {@code JooqSlackLinkCodeRepository} 와 같은 의미.
 *
 * <p>클래스 단위 {@code @Transactional} 은 지우면 안 된다 — 트랜잭션이 없으면 RLS 컨텍스트가 심기지 않는다.
 */
@PlatformMyBatisRepository
@Transactional
public class MyBatisSlackLinkCodeRepository implements SlackLinkCodeRepository {

  private final SlackLinkCodeMapper mapper;
  private final PlatformLocks locks;

  public MyBatisSlackLinkCodeRepository(SlackLinkCodeMapper mapper, PlatformLocks locks) {
    this.mapper = mapper;
    this.locks = locks;
  }

  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public void lockSends(long tenantId) {
    locks.xactLock("slack-link-send:" + tenantId);
  }

  @Override
  public List<Instant> recentSendsByRequester(long userId, Instant since, int limit) {
    return mapper.selectSendsByRequester(userId, since, limit, 0);
  }

  @Override
  public List<Instant> recentSendsByRecipient(
      long workspaceId, String externalUserId, Instant since, int limit) {
    return mapper.selectSendsByRecipient(workspaceId, externalUserId, since, limit, 0);
  }

  @Override
  public void recordSend(long userId, long workspaceId, String externalUserId, Instant sentAt) {
    mapper.insertSend(userId, workspaceId, externalUserId, sentAt);
  }

  @Override
  public int deleteSendsBefore(Instant cutoff) {
    return mapper.deleteSendsBefore(cutoff);
  }

  /** Tibero MERGE 는 같은 키가 동시에 처음 들어오면 한쪽이 중복 키로 실패할 수 있어 한 번 다시 시도한다(다시 돌면 갱신). */
  @Override
  public void save(SlackLinkCode code) {
    PlatformRetries.runOnceOnDuplicateKey(() -> mapper.upsertCode(code));
  }

  @Override
  public Optional<SlackLinkCode> findUsable(long userId, long workspaceId, Instant now) {
    return Optional.ofNullable(
        mapper.selectUsable(userId, workspaceId, null, now, SlackLinkCode.MAX_ATTEMPTS));
  }

  @Override
  @Transactional(propagation = Propagation.MANDATORY)
  public Optional<SlackLinkCode> claimAttempt(
      long userId, long workspaceId, String externalUserId, Instant now) {
    // Tibero 에 RETURNING 이 없어 조건부 UPDATE(행 잠금) 뒤 같은 트랜잭션에서 그 행을 읽는다. 방금 올린 값이 5 일 수 있어 상한은 6 으로
    // 읽는다.
    if (mapper.incrementAttempts(
            userId, workspaceId, externalUserId, now, SlackLinkCode.MAX_ATTEMPTS)
        == 0) {
      return Optional.empty();
    }
    return Optional.ofNullable(
        mapper.selectUsable(
            userId, workspaceId, externalUserId, now, SlackLinkCode.MAX_ATTEMPTS + 1));
  }

  @Override
  public boolean delete(long id) {
    return mapper.deleteCode(id) > 0;
  }

  @Override
  public int deleteByUser(long userId) {
    return mapper.deleteCodesByUser(userId);
  }
}
