package com.smartfirehub.notification.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.notification.repository.SlackLinkCode;
import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.Param;

/**
 * slack_link_code·slack_link_send MyBatis 매퍼(WD-2017). SQL 은 {@code
 * mybatis/notification/SlackLinkCodeMapper.xml}. 테넌트는 정책(RLS)과 열 DEFAULT 가 맡는다.
 */
@PlatformMapper
public interface SlackLinkCodeMapper {

  /** since 뒤 이 사용자의 발송 시각, 최신순. */
  List<Instant> selectSendsByRequester(
      @Param("userId") long userId,
      @Param("since") Instant since,
      @Param("limit") int limit,
      @Param("offset") int offset);

  /** since 뒤 이 Slack 계정이 받은 발송 시각, 최신순. */
  List<Instant> selectSendsByRecipient(
      @Param("workspaceId") long workspaceId,
      @Param("externalUserId") String externalUserId,
      @Param("since") Instant since,
      @Param("limit") int limit,
      @Param("offset") int offset);

  int insertSend(
      @Param("userId") long userId,
      @Param("workspaceId") long workspaceId,
      @Param("externalUserId") String externalUserId,
      @Param("sentAt") Instant sentAt);

  int deleteSendsBefore(@Param("cutoff") Instant cutoff);

  /** (사용자, 워크스페이스) upsert — failed_attempts 는 0 으로 둔다. */
  int upsertCode(SlackLinkCode code);

  /**
   * 만료 전이고 failed_attempts 가 maxAttempts 미만인 코드. externalUserId 가 null 이면 ID 를 가리지 않는다. 없으면 null.
   */
  SlackLinkCode selectUsable(
      @Param("userId") long userId,
      @Param("workspaceId") long workspaceId,
      @Param("externalUserId") String externalUserId,
      @Param("now") Instant now,
      @Param("maxAttempts") int maxAttempts);

  /** 쓸 수 있는 코드의 시도 횟수를 1 올린다. 바뀐 행 수를 돌려준다. */
  int incrementAttempts(
      @Param("userId") long userId,
      @Param("workspaceId") long workspaceId,
      @Param("externalUserId") String externalUserId,
      @Param("now") Instant now,
      @Param("maxAttempts") int maxAttempts);

  int deleteCode(@Param("id") long id);

  int deleteCodesByUser(@Param("userId") long userId);
}
