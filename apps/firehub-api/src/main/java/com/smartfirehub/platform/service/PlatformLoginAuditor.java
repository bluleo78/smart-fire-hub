package com.smartfirehub.platform.service;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.auth.service.LoginAttemptService;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 운영자 콘솔(플랫폼 평면) 로그인의 성공·실패를 {@code audit_log} 에 남긴다(WD-1311).
 *
 * <p>테넌트 로그인({@code AuthService})과 같은 모양의 행을 쓰되 {@code tenant_id} 가 NULL 로 남는다 — 테넌트 감사 화면에는 보이지 않고
 * 운영자 콘솔 감사 검색에서만 보인다. NULL 은 이 클래스가 아니라 호출 경로가 보장한다: 운영 요청은 {@code PlatformPlaneFilter} 가 테넌트
 * 컨텍스트를 비우고, {@code PlatformAuthService.login} 은 컨텍스트가 남은 호출을 쓰기 전에 거부한다. 모든 행의 metadata 첫 키는
 * {@code plane=platform}.
 *
 * <p>감사는 판정이 아니라 기록이라, 실패 기록은 저장점(NESTED)에서 써서 기록이 깨져도 로그인 응답과 실패 카운터 커밋을 건드리지 않는다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class PlatformLoginAuditor {

  /** 로그인 실패 사유 — 감사 설명과 {@code metadata.reason} 에 쓴다. */
  public enum Failure {
    UNKNOWN_USER("없는 아이디"),
    BAD_PASSWORD("비밀번호 불일치"),
    NOT_OPERATOR("운영자 권한 없음"),
    DEACTIVATED("비활성 계정"),
    LOCKED("잠긴 계정"),
    IP_LIMITED("IP 로그인 제한");

    final String label;

    Failure(String label) {
      this.label = label;
    }
  }

  private final AuditLogService auditLogService;
  private final UserRepository userRepository;
  private final PlatformTransactionManager transactionManager;

  /**
   * 잠금·IP 제한 거부를 1분 창에서 합치는 캐시. 거부 상태에서는 실패 카운터가 더 오르지 않아 합치지 않으면 요청마다 감사 행이 끝없이 쌓인다. 키는 사유 이름을 앞에
   * 붙여 잠금(아이디)·IP 제한(IP 키)이 겹치지 않게 한다. 인스턴스 메모리 기준이다.
   */
  private final Cache<String, Boolean> recentRejections =
      Caffeine.newBuilder().expireAfterWrite(Duration.ofMinutes(1)).maximumSize(100_000).build();

  /** IP 제한 거부 한 창에서 남길 서로 다른 아이디의 상한 — 스프레이 추적에는 표본이면 충분하고 행이 끝없이 늘지 않게 한다. */
  public static final int IP_LIMITED_USERNAME_SAMPLE_MAX = 20;

  /**
   * IP 키별 1분 창의 거부 집계(WD-1311 리뷰 후속). 창의 첫 쓰기 때 만들어지고 1분 뒤 사라진다. 같은 IP 에서 여러 아이디로 돌려 보는 비밀번호 스프레이를
   * 감사에서 추적할 수 있게 거부 건수와 시도한 아이디 표본을 모은다. 창마다 표본을 들어 무거우므로 상한을 잠금 합침 캐시보다 낮게 둔다 — 넘치면 오래된 창이 먼저 빠져
   * 그 IP 의 다음 거부가 새 창으로 다시 남을 뿐이다.
   */
  private final Cache<String, IpRejectionWindow> ipRejectionWindows =
      Caffeine.newBuilder().expireAfterWrite(Duration.ofMinutes(1)).maximumSize(10_000).build();

  /** IP 한 창의 거부 집계 — 건수와 처음 본 순서의 아이디 표본(상한 {@link #IP_LIMITED_USERNAME_SAMPLE_MAX}). */
  private static final class IpRejectionWindow {
    private int attempts;
    private final LinkedHashSet<String> usernames = new LinkedHashSet<>();

    /**
     * 거부 한 건을 더한다. 표본에 새로 든 아이디면 같은 잠금 안에서 뜬 건수·표본을 돌려주고(행 metadata 의 두 값이 어긋나지 않게), 이미 본 아이디나 상한을
     * 넘은 새 아이디면 null.
     */
    synchronized Map<String, Object> add(String username) {
      attempts++;
      if (usernames.contains(username) || usernames.size() >= IP_LIMITED_USERNAME_SAMPLE_MAX) {
        return null;
      }
      usernames.add(username);
      Map<String, Object> snapshot = new LinkedHashMap<>();
      snapshot.put("mergedAttempts", attempts);
      snapshot.put("attemptedUsernames", List.copyOf(usernames));
      return snapshot;
    }

    /** 기록에 실패한 아이디를 표본에서 빼 다음 거부가 다시 쓰게 한다(건수는 그대로). */
    synchronized void forget(String username) {
      usernames.remove(username);
    }
  }

  /**
   * 로그인 성공 행을 호출자 트랜잭션에서 바로 쓴다. 성공 기록은 로그인 자체와 한 덩어리라 저장점 없이 예외를 그대로 전파한다.
   *
   * @param userId 로그인한 계정 id
   * @param username 로그인한 계정 아이디
   */
  public void recordSuccess(long userId, String username) {
    write(userId, username, "LOGIN", "운영자 콘솔 로그인 성공", "SUCCESS", null, Map.of());
  }

  /**
   * 로그인 실패 행을 저장점에서 쓴다. 없는 아이디면 {@code user} 가 null 이라 입력한 아이디를 그대로 남긴다(길이는 감사 서비스가 자른다).
   *
   * @return 남겼으면 true, 기록이 실패했으면 false
   */
  public boolean recordFailure(String username, UserResponse user, Failure reason) {
    return inSavepoint("LOGIN", username, () -> logFailure(user, username, reason));
  }

  /** 실패 감사 행 한 건을 쓴다(저장점은 호출자가 연다). */
  private void logFailure(UserResponse user, String username, Failure reason) {
    logFailure(user, username, reason, Map.of());
  }

  /** 실패 감사 행 한 건을 metadata 덧붙임과 함께 쓴다(저장점은 호출자가 연다). */
  private void logFailure(
      UserResponse user, String username, Failure reason, Map<String, Object> extra) {
    write(
        user != null ? user.id() : null,
        user != null ? user.username() : username,
        "LOGIN",
        "운영자 콘솔 로그인 실패 — " + reason.label,
        "FAILURE",
        reason,
        extra);
  }

  /**
   * 연속 실패로 계정이 막 잠긴 순간을 저장점에서 남긴다. 계정이 있을 때만 호출한다. 실패 카운터는 테넌트 로그인과 함께 세므로 문구에 「운영자 콘솔 5회」라고 쓰지 않고
   * 잠긴 곳만 밝힌다 — 조사자가 콘솔에 5번 대입됐다고 오해하지 않게.
   */
  public void recordAccountLocked(UserResponse user) {
    inSavepoint(
        "ACCOUNT_LOCKED",
        user.username(),
        () ->
            write(
                user.id(),
                user.username(),
                "ACCOUNT_LOCKED",
                "로그인 " + LoginAttemptService.MAX_ATTEMPTS + "회 연속 실패로 계정 잠금(운영자 콘솔에서 잠김)",
                "SUCCESS",
                null,
                Map.of()));
  }

  /**
   * 잠긴 계정의 로그인 거부를 아이디당 1분에 1건으로 남긴다. 합침 키는 감사 행에 실리는 것과 같은 길이로 자른 아이디다.
   *
   * @param username 감사 행에 남길 정규화된 아이디
   */
  public void recordLockedRejection(String username) {
    recordRejectionOncePerMinute(
        AuditLogService.truncate(username, AuditLogService.USERNAME_MAX), username, Failure.LOCKED);
  }

  /**
   * IP 로그인 제한으로 거부한 로그인을 남긴다(WD-1311 리뷰 후속). IP 키당 1분 창에서 <b>처음 보는 아이디마다</b> 한 건을 쓰고(표본 상한 {@link
   * #IP_LIMITED_USERNAME_SAMPLE_MAX}개), 행 metadata 에 그 창의 지금까지 거부 건수({@code mergedAttempts})와 시도한
   * 아이디 표본({@code attemptedUsernames})을 싣는다. 예전처럼 IP 키당 1건만 남기면 그 사이 다른 아이디로 돌려 본 비밀번호 스프레이가 감사에 남지
   * 않는다. 같은 아이디의 반복과 상한을 넘은 아이디는 건수에만 든다 — {@code mergedAttempts} 는 그 행을 쓸 때까지의 건수라, 마지막 새 아이디 뒤의
   * 거부는 행으로 남지 않는다(창 끝 요약 행은 두지 않았다).
   *
   * @param ipKey 제한에 걸린 IP 키({@code LoginIpThrottleService.blockedKey} 값)
   * @param username 감사 행에 남길 정규화된 아이디
   */
  public void recordIpLimitedRejection(String ipKey, String username) {
    String sampleName = AuditLogService.truncate(username, AuditLogService.USERNAME_MAX);
    IpRejectionWindow window = ipRejectionWindows.get(ipKey, k -> new IpRejectionWindow());
    Map<String, Object> extra = window.add(sampleName);
    if (extra == null) {
      return;
    }
    boolean recorded =
        inSavepoint(
            "LOGIN",
            username,
            () -> {
              UserResponse user = userRepository.findByUsername(username).orElse(null);
              logFailure(user, username, Failure.IP_LIMITED, extra);
            });
    if (!recorded) {
      window.forget(sampleName); // 못 남겼으면 같은 아이디의 다음 거부가 다시 시도하게 한다
    }
  }

  /**
   * 거부한 로그인을 같은 사유·합침 키당 1분에 1건으로 남긴다. 없는 아이디도 거부될 수 있어 사용자 조회 결과가 비어도 된다. 키에 사유 이름을 앞에 붙여 잠금(아이디)과
   * IP 제한(IP 키)이 겹치지 않게 한다.
   */
  private void recordRejectionOncePerMinute(String dedupKey, String username, Failure reason) {
    String key = reason.name() + ":" + dedupKey;
    if (recentRejections.asMap().putIfAbsent(key, Boolean.TRUE) != null) {
      return;
    }
    // 사용자 조회도 쓰기와 같은 저장점 안에서 한다 — 조회가 실패한 PG 문장이어도 호출자 트랜잭션을 깨뜨리지 않고, 예외도 로그인 거부 경로로 새지 않는다.
    boolean recorded =
        inSavepoint(
            "LOGIN",
            username,
            () -> {
              UserResponse user = userRepository.findByUsername(username).orElse(null);
              logFailure(user, username, reason);
            });
    if (!recorded) {
      recentRejections.invalidate(key); // 못 남겼으면 다음 거부가 다시 시도하게 한다
    }
  }

  /**
   * 감사 행 한 건을 쓴다. IP·User-Agent 는 null 로 넘겨 감사 서비스가 지금 요청에서 채우게 한다(같은 ClientIpExtractor 를 쓴다).
   * resource 는 늘 {@code auth}, resource_id 는 없다.
   */
  private void write(
      Long userId,
      String username,
      String actionType,
      String description,
      String result,
      Failure reason,
      Map<String, Object> extra) {
    auditLogService.log(
        userId,
        username,
        actionType,
        "auth",
        null,
        description,
        null,
        null,
        result,
        null,
        platformMetadata(reason, extra));
  }

  /** metadata — {@code plane} 이 항상 첫 키이고, 실패면 {@code reason}, 그 뒤에 덧붙임(IP 제한 집계 등)이 따른다. */
  private Map<String, Object> platformMetadata(Failure reason, Map<String, Object> extra) {
    Map<String, Object> metadata = new LinkedHashMap<>();
    metadata.put("plane", "platform");
    if (reason != null) {
      metadata.put("reason", reason.name());
    }
    metadata.putAll(extra);
    return metadata;
  }

  /**
   * 본문을 로그인 트랜잭션 안의 저장점(NESTED)에서 실행한다. PG 는 실패한 문장이 트랜잭션 전체를 깨뜨리므로 try/catch 만으로는 부족하고 저장점까지 되돌려야
   * 호출자가 이어서 커밋할 수 있다.
   *
   * @return 성공하면 true, RuntimeException 으로 실패하면 경고만 남기고 false
   */
  private boolean inSavepoint(String actionType, String username, Runnable body) {
    TransactionTemplate savepoint = new TransactionTemplate(transactionManager);
    savepoint.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    try {
      savepoint.executeWithoutResult(s -> body.run());
      return true;
    } catch (RuntimeException e) {
      log.warn("운영자 콘솔 {} 감사 기록 실패 — 로그인 응답은 그대로 둔다: {}", actionType, username, e);
      return false;
    }
  }
}
