package com.smartfirehub.auth.service;

import com.smartfirehub.auth.exception.InvalidTokenException;
import com.smartfirehub.auth.exception.RefreshTokenReusedException;
import com.smartfirehub.auth.repository.RefreshTokenRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * 리프레시 토큰 회전 + 재사용 탐지. <b>두 평면이 공유하는 정책</b>이다.
 *
 * <p>{@code refresh_token} 은 전역 테이블이라 테넌트 평면({@code AuthService})과 운영자 평면 ({@code
 * PlatformAuthService})이 같은 회전 기계를 쓴다. 그런데 이 18줄이 두 서비스에 복사돼 있었고 이미 조금씩 어긋나기 시작했다 — 회전 정책이 바뀔 때 한쪽만
 * 고치면 <b>한 평면에서만</b> 탈취 탐지가 느슨해지는데, 그것은 컴파일도 테스트도 알려주지 않는 종류의 어긋남이다. 해시를 {@link RefreshTokenHasher}
 * 로 통일한 것과 같은 이유로 회전도 한 곳에 둔다.
 *
 * <p><b>회전 유예</b>(WD-1141): 탭 사이 잠금이 없는 환경에서는 이긴 탭이 회전을 마친 <b>뒤에</b> 도착한 진 탭의 재제시가 재사용으로 걸려 패밀리 전체를
 * 죽였다 — 세션이 살아 있던 이긴 탭까지 로그아웃되는 결과다. 그래서 회전 직후 {@link #GRACE_WINDOW} 안에 온 재제시는 탈취로 보지 않고 패밀리를 폐기하지
 * 않는다. 유예 밖은 오늘처럼 패밀리 폐기다.
 *
 * <p><b>재전송</b>(WD-2055): 갱신 응답을 받기 전에 새로고침한 브라우저는 새 쿠키를 잃고 옛 토큰을 다시 보낸다. 회전 때 브라우저의 재전송 키 해시와 후속
 * 토큰 발급 시각을 옛 토큰 행에 적어 두고, 유예 안에 <b>같은 키</b>로 다시 오면 후속 토큰이 살아 있을 때만 <b>같은</b> 후속 토큰을 돌려준다. 새 가지는
 * 생기지 않고, 키가 없는 쪽(쿠키만 훔친 쪽)은 401 만 받아 얻는 것이 없다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class RefreshTokenRotation {

  /**
   * 회전 직후 재제시가 패밀리 폐기로 이어지지 않게 하는 유예 창 (WD-1141).
   *
   * <p>값은 <b>상수</b>다 — 이 창은 보안 정책이라 프로파일·환경에 따라 달라지면 배포마다 탈취 탐지 기준이 달라진다. 5초는 진 탭의 재확인(클라이언트가 이긴 탭의
   * 새 쿠키를 다시 보낼 때까지의 대기)보다 넉넉하고, 재사용자가 유예에 머무를 수 있는 시간은 짧다.
   */
  static final Duration GRACE_WINDOW = Duration.ofSeconds(5);

  /**
   * 토큰을 쓸 수 없을 때 쓰는 공통 거절 문구 — 재사용({@link RefreshTokenReusedException}) 문구와 일부러 다르다.
   *
   * <p>회전 유예(WD-1141) 안의 재제시도 이 문구를 쓴다: 유예의 재제시는 탈취가 아니라 동시 갱신의 진 쪽이라, 재사용 문구를 주면 탈취 탐지와 같은 경로로 보이기
   * 때문이다.
   */
  private static final String INVALID_TOKEN_MESSAGE = "만료되었거나 폐기된 토큰입니다. 다시 로그인해 주세요.";

  /** 토큰 행을 찾지 못했을 때의 거절. */
  private static final Supplier<InvalidTokenException> TOKEN_ROW_MISSING =
      () -> new InvalidTokenException("토큰 정보를 찾을 수 없습니다. 다시 로그인해 주세요.");

  /** 재전송 키의 유효 길이(WD-2055). 벗어난 값은 키가 없는 것으로 본다 — 짧은 키는 추측할 수 있고, 긴 값은 받을 이유가 없다. */
  private static final int MIN_REPLAY_KEY_LENGTH = 32;

  private static final int MAX_REPLAY_KEY_LENGTH = 128;

  private final RefreshTokenRepository refreshTokenRepository;

  /** 갱신과 세션 폐기를 줄 세우는 사용자 행 잠금에 쓴다(WD-2092). */
  private final UserRepository userRepository;

  /**
   * {@link #rotate} 결과 — 호출자가 후속 토큰을 만들 재료다.
   *
   * @param familyId 후속 토큰이 이어갈 패밀리
   * @param successorJti 후속 토큰의 jti. 옛 토큰 해시에서 정해져, 원문을 저장하지 않고도 같은 토큰을 다시 만들 수 있다
   * @param successorIssuedAt 후속 토큰 발급 시각(초 단위)
   * @param replay 이미 회전한 토큰의 재전송이면 true — 호출자는 새로 저장하지 않고 {@link #requireLiveSuccessor} 를 거친다
   */
  public record Rotation(
      UUID familyId, String successorJti, Instant successorIssuedAt, boolean replay) {}

  /**
   * 제시된 토큰을 폐기하고 후속 토큰의 재료를 돌려준다. 새 토큰은 호출자가 같은 패밀리로 발급한다.
   *
   * <p>이미 폐기된 토큰이 다시 오면 탈취를 의심해 <b>패밀리 전체</b>를 폐기한다. 회전 체인이 로그인마다 새로 시작되므로 패밀리 = 하나의 로그인 세션이다. 다만
   * 회전 커밋 직후 {@link #GRACE_WINDOW} 안에 온 재제시는 동시 갱신의 진 쪽으로 보아 패밀리를 폐기하지 않고 401 로만 돌려보낸다(WD-1141).
   *
   * <p>같은 토큰으로 <b>동시에</b> 들어온 두 갱신 중 늦은 쪽(사용자 행 잠금을 기다린 뒤 유효성 검사에서 걸린다, WD-2092)은 거부만 하고 패밀리는 폐기하지
   * 않는다. 둘 다 통과시키면 한 토큰에서 살아 있는 가지가 둘 생기고, 재사용으로 몰면 여러 탭이 부팅하며 동시에 갱신하는 정상 사용자의 세션까지 끊긴다.
   *
   * <p>예외: 유예 안에 온 재제시(늦은 쪽 포함)의 재전송 키가 회전 때 기록한 것과 같으면 거부하지 않고 재전송({@code replay=true})으로
   * 돌려준다(WD-2055). 회전 기록은 폐기와 같은 트랜잭션에 쓰므로, 사용자 행 잠금을 기다린 늦은 쪽은 이긴 쪽의 기록을 볼 수 있다.
   *
   * <p><b>호출자 계약</b>: 패밀리 폐기를 쓴 뒤 {@link RefreshTokenReusedException} 을 던진다. 호출자 트랜잭션이 이 예외로 롤백되면
   * 폐기도 함께 사라져 탐지가 아무것도 막지 못하므로(WD-268), 호출자는 {@code @Transactional(noRollbackFor =
   * RefreshTokenReusedException.class)} 여야 한다. 유예 경로는 폐기를 하지 않으므로 패밀리 폐기 롤백과 무관하다.
   *
   * @param tokenHash {@link RefreshTokenHasher} 로 해시한 값
   * @param replayKey 브라우저의 재전송 키 원문. 없거나 길이가 형식 밖이면 재전송하지 않는다
   * @return 패밀리와 후속 토큰의 재료
   * @throws RefreshTokenReusedException 재사용 — 패밀리 전체를 폐기했다
   * @throws InvalidTokenException 폐기·만료·미존재 — 어느 경우든 다시 로그인해야 한다
   */
  public Rotation rotate(String tokenHash, String replayKey) {
    if (refreshTokenRepository.isTokenRevoked(tokenHash)) {
      if (withinGrace(tokenHash)) {
        return replayWithinGrace(tokenHash, replayKey);
      }
      throw revokeReusedFamily(tokenHash);
    }
    // 폐기와 겹치지 않게 사용자 행을 잠근 뒤에 유효성을 본다 — 폐기가 먼저였다면 여기서 폐기된 토큰으로 보인다(WD-2092).
    var owner = lockSessionOwner(tokenHash);
    if (!refreshTokenRepository.existsValidToken(tokenHash)) {
      // 만료·미존재, 또는 위 검사 뒤에 다른 갱신의 회전이 커밋됐다 — 뒤의 경우만 재전송이 될 수 있다.
      return replayOrReject(tokenHash, replayKey);
    }

    UUID familyId =
        owner.map(RefreshTokenRepository.TokenOwner::familyId).orElseThrow(TOKEN_ROW_MISSING);
    if (!refreshTokenRepository.revokeByTokenHash(tokenHash)) {
      // 안전망 — 동시 갱신의 늦은 쪽은 사용자 행 잠금을 기다려 위 유효성 검사에서 걸린다(WD-2092). 그래도 0행이면 다른 쪽이 먼저
      // 회전·폐기한 것이라, 가지를 늘리지 않는다.
      return replayOrReject(tokenHash, replayKey);
    }
    // JWT 의 시각은 초 단위라, 저장해 두고 다시 만들 때 같은 값이 되도록 여기서 자른다.
    Instant issuedAt = Instant.now().truncatedTo(ChronoUnit.SECONDS);
    if (isUsableReplayKey(replayKey)) {
      refreshTokenRepository.recordRotation(
          tokenHash,
          RefreshTokenHasher.hash(replayKey),
          LocalDateTime.ofInstant(issuedAt, ZoneOffset.UTC));
    }
    return new Rotation(familyId, successorJti(tokenHash), issuedAt, false);
  }

  /**
   * 재전송으로 다시 만든 후속 토큰이 아직 살아 있는지 확인한다(WD-2055).
   *
   * <p>후속 토큰이 이미 쓰였거나 로그아웃·패밀리 폐기로 죽었으면 주지 않는다. 그사이 테넌트가 강등돼 다시 만든 토큰이 달라진 경우도 여기서 걸린다.
   *
   * @param successorHash 다시 만든 후속 토큰의 해시
   * @throws InvalidTokenException 살아 있는 후속 토큰이 아니다
   */
  public void requireLiveSuccessor(String successorHash) {
    if (!refreshTokenRepository.existsValidToken(successorHash)) {
      log.warn("재전송 거절 — 후속 토큰이 살아 있지 않음 successorHash={}", successorHash);
      throw new InvalidTokenException(INVALID_TOKEN_MESSAGE);
    }
    // 쿠키와 키를 함께 가로챈 쪽의 재전송도 흔적은 남게 한다 — 키는 해시로도 적지 않는다.
    log.info("회전 유예 내 재전송 — 같은 후속 토큰을 돌려준다 successorHash={}", successorHash);
  }

  /** 회전하지 못한 토큰의 처리(WD-2055): 방금 다른 갱신이 회전한 토큰이면 재전송 판정으로 보내고, 만료·미존재면 401 이다. */
  private Rotation replayOrReject(String tokenHash, String replayKey) {
    // withinGrace 는 폐기된 행만 참이다 — 만료·미존재 토큰은 바로 401 로 끝난다.
    if (withinGrace(tokenHash)) {
      return replayWithinGrace(tokenHash, replayKey);
    }
    throw new InvalidTokenException(INVALID_TOKEN_MESSAGE);
  }

  /** 유예 안 재제시의 판정(WD-2055): 회전 때 기록한 것과 같은 키일 때만 재전송이고, 그 밖은 401 이다. 패밀리는 폐기하지 않는다. */
  private Rotation replayWithinGrace(String tokenHash, String replayKey) {
    if (isUsableReplayKey(replayKey)) {
      var successorIssuedAt =
          refreshTokenRepository.findSuccessorIssuedAt(
              tokenHash, RefreshTokenHasher.hash(replayKey));
      if (successorIssuedAt.isPresent()) {
        Instant issuedAt = successorIssuedAt.get().toInstant(ZoneOffset.UTC);
        return new Rotation(familyIdOf(tokenHash), successorJti(tokenHash), issuedAt, true);
      }
    }
    // 회전 커밋 직후에 온 재제시 — 동시 갱신에서 진 쪽이다. 패밀리를 죽이면 이긴 탭의 세션까지 로그아웃되므로,
    // 401 을 돌려 클라이언트가 이긴 탭의 새 쿠키로 재확인하게 한다(WD-1141).
    // 유예는 패밀리 폐기를 건너뛰므로 거절된 재제시의 흔적은 이 로그뿐이다(WD-1141 리뷰) —
    // tokenHash 는 해시라 원문이 아니고, 원본 리프레시 토큰은 어디에도 적지 않는다.
    log.warn("회전 유예 내 재사용 — 패밀리 폐기 생략 tokenHash={}", tokenHash);
    throw new InvalidTokenException(INVALID_TOKEN_MESSAGE);
  }

  /** 토큰이 속한 패밀리 — 회전과 재전송 모두 후속 토큰이 같은 로그인 세션을 이어가게 한다. */
  private UUID familyIdOf(String tokenHash) {
    return refreshTokenRepository
        .findFamilyIdByTokenHash(tokenHash)
        .orElseThrow(TOKEN_ROW_MISSING);
  }

  /** 후속 토큰의 jti — 한 토큰은 한 번만 회전하므로 겹치지 않는다. 서명 키 없이는 jti 를 알아도 토큰을 만들 수 없다. */
  private static String successorJti(String tokenHash) {
    return RefreshTokenHasher.hash("refresh-successor:" + tokenHash);
  }

  /** 재전송 키로 받을 값인지 — 형식 밖이면 키가 없는 것으로 보아 기존 401 동작을 그대로 따른다. */
  private static boolean isUsableReplayKey(String replayKey) {
    return replayKey != null
        && replayKey.length() >= MIN_REPLAY_KEY_LENGTH
        && replayKey.length() <= MAX_REPLAY_KEY_LENGTH;
  }

  /**
   * 회전 유예(WD-1141) — 이미 폐기된 토큰이 {@link #GRACE_WINDOW} 안에 재제시됐으면 true.
   *
   * <p>폐기 시각이 비어 있으면(마이그레이션 이전에 폐기된 행) 유예를 적용하지 않는다 — 그때는 오늘처럼 재사용으로 패밀리를 폐기한다.
   *
   * <p>비교 기준은 {@link RefreshTokenRepository#revokedAtNow()} — 폐기를 찍는 시각과 같은 시계다(WD-1141 반려 3차 5).
   * 노드마다 기본 시간대가 다르면 5초 유예가 몇 시간씩 벌어진다.
   *
   * <p>아래 한도({@code revokedAt <= now + GRACE_WINDOW})는 **위쪽**도 막는다: 폐기 시각이 크게 미래로 찍혀 있으면(잘못 적힌 값)
   * 유예 밖 재사용까지 무한히 관용해 패밀리 폐기가 영원히 미뤄진다. 다만 유예를 잴 때와 폐기를 찍을 때가 다른 노드의 시계라 {@code now} 에 바로 대면, 시계가
   * 앞선 쪽이 찍은 폐기 시각이 유예 밖으로 밀려 정상 재제시까지 탈취로 몰린다 — 그래서 한도에 {@link #GRACE_WINDOW} 만큼의 시계 여유를 둔다. 여유까지
   * 넘는 미래 값은 애초에 유예로 세지 않는다.
   */
  private boolean withinGrace(String tokenHash) {
    LocalDateTime now = RefreshTokenRepository.revokedAtNow();
    LocalDateTime windowStart = now.minus(GRACE_WINDOW);
    // 시계 여유: 폐기를 찍은 노드의 시계가 이쪽보다 앞서 있어도 유예로 세지 않게 막지 않는다(5초를 넘는 미래 값은 그대로 밖).
    LocalDateTime windowEnd = now.plus(GRACE_WINDOW);
    return refreshTokenRepository
        .findRevokedAt(tokenHash)
        .filter(revokedAt -> !revokedAt.isBefore(windowStart))
        .filter(revokedAt -> !revokedAt.isAfter(windowEnd))
        .isPresent();
  }

  /**
   * 토큰 소유자의 사용자 행을 호출자 트랜잭션이 끝날 때까지 잠근다(WD-2092). 토큰 행이 없으면 잠그지 않고 기존 401 경로를 탄다.
   *
   * <p>갱신은 옛 토큰 폐기와 후속 토큰 저장을 한 트랜잭션에서 한다. 잠금이 없으면 겹친 폐기 UPDATE 는 옛 토큰 행만 기다리고, 문장 시작 때 없던 후속 토큰은
   * 보지 못해 남긴다. 갱신과 모든 폐기 경로가 같은 행을 먼저 잠그면(순서는 항상 {@code user} → {@code refresh_token}) 뒤에 온 폐기가 후속
   * 토큰까지 본다.
   *
   * <p>{@link #rotate} 맨 앞에 두지 않는다: 동시 갱신의 진 쪽이 여기서 유예 창보다 오래 기다리면, 그 뒤의 폐기 검사에서 유예 밖 재사용으로 몰려 이긴
   * 쪽의 패밀리까지 죽는다. 첫 폐기 검사를 통과한 뒤에 잠그면 진 쪽은 401 만 받는다.
   *
   * <p>이 보장은 갱신이 만든 후속 토큰에만 해당한다 — 새 패밀리를 시작하는 로그인·워크스페이스 선택은 이 잠금에 참여하지 않는다.
   *
   * @return 잠근 토큰 행의 소유 정보. 토큰 행이 없으면 empty
   */
  private Optional<RefreshTokenRepository.TokenOwner> lockSessionOwner(String tokenHash) {
    Optional<RefreshTokenRepository.TokenOwner> owner =
        refreshTokenRepository.findOwnerByTokenHash(tokenHash);
    owner.ifPresent(found -> userRepository.lockActiveFlag(found.userId()));
    return owner;
  }

  /**
   * 로그인 세션 하나(패밀리)를 폐기한다 — 재사용 탐지와 두 평면의 「이 세션 로그아웃」이 함께 쓴다(WD-2092).
   *
   * <p>사용자 행을 먼저 잠가 진행 중인 갱신이 끝난 뒤에 폐기하므로, 그 갱신이 만든 후속 토큰도 함께 끊긴다. 잠금이 커밋까지 이어지도록 호출자 트랜잭션 안에서 부른다.
   */
  public void revokeFamily(RefreshTokenRepository.TokenOwner owner) {
    userRepository.lockActiveFlag(owner.userId());
    refreshTokenRepository.revokeByFamilyId(owner.familyId());
  }

  /** 재사용 대응: 토큰의 패밀리 전체를 폐기하고, 호출자가 던질 예외를 돌려준다. */
  private RefreshTokenReusedException revokeReusedFamily(String tokenHash) {
    refreshTokenRepository.findOwnerByTokenHash(tokenHash).ifPresent(this::revokeFamily);
    return new RefreshTokenReusedException();
  }
}
