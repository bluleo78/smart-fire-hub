package com.smartfirehub.auth.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import java.time.LocalDateTime;
import java.util.UUID;
import org.apache.ibatis.annotations.Param;

/**
 * refresh_token MyBatis 매퍼(WD-706). SQL 은 {@code mybatis/auth/RefreshTokenMapper.xml}.
 *
 * <p>문장 1:1 바인딩만 한다. 시각은 jOOQ 구현과 같이 자바 {@link LocalDateTime} 으로 넘긴다(UTC JVM 전제).
 */
@PlatformMapper
public interface RefreshTokenMapper {

  int insert(
      @Param("userId") Long userId,
      @Param("tokenHash") String tokenHash,
      @Param("expiresAt") LocalDateTime expiresAt,
      @Param("familyId") UUID familyId,
      @Param("plane") String plane);

  /** 폐기되지 않고 {@code now} 이후에 만료되는 토큰 수. */
  int countValid(@Param("tokenHash") String tokenHash, @Param("now") LocalDateTime now);

  int countRevoked(@Param("tokenHash") String tokenHash);

  /**
   * 이미 폐기된 토큰의 폐기 시각 (WD-1141 회전 유예). 없으면 null 이고, 그때는 유예를 적용하지 않는다.
   */
  LocalDateTime selectRevokedAt(@Param("tokenHash") String tokenHash);

  /** 옛 토큰 행에 회전 기록을 적는다(WD-2055). */
  int updateRotation(
      @Param("tokenHash") String tokenHash,
      @Param("replayKeyHash") String replayKeyHash,
      @Param("successorIssuedAt") LocalDateTime successorIssuedAt);

  /** 폐기됐고 재전송 키 해시가 같은 행의 후속 토큰 발급 시각(WD-2055). 없으면 null. */
  LocalDateTime selectSuccessorIssuedAt(
      @Param("tokenHash") String tokenHash, @Param("replayKeyHash") String replayKeyHash);

  /** family_id 를 36자 문자열로 읽는다(PG uuid·Tibero VARCHAR2(36) 공통). 없으면 null. */
  String selectFamilyId(@Param("tokenHash") String tokenHash);

  /** 토큰 행의 패밀리·사용자·평면(WD-1176). 없으면 null. */
  TokenOwnerRow selectOwner(@Param("tokenHash") String tokenHash);

  int revokeByTokenHash(
      @Param("tokenHash") String tokenHash, @Param("revokedAt") LocalDateTime revokedAt);

  int revokeByFamilyId(
      @Param("familyId") UUID familyId, @Param("revokedAt") LocalDateTime revokedAt);

  int revokeAllByUserIdAndPlane(
      @Param("userId") Long userId,
      @Param("plane") String plane,
      @Param("revokedAt") LocalDateTime revokedAt);

  int revokeAllByUserId(@Param("userId") Long userId, @Param("revokedAt") LocalDateTime revokedAt);

  /** 만료됐거나, 폐기되고 생성 뒤 {@code revokedBefore} 이전인 토큰을 지운다. */
  int deleteExpired(
      @Param("now") LocalDateTime now, @Param("revokedBefore") LocalDateTime revokedBefore);
}
