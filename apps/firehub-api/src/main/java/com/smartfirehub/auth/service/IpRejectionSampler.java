package com.smartfirehub.auth.service;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

/**
 * IP 제한으로 거부된 로그인을 IP 키별 1분 창에서 집계하는 공용 표본기(WD-1311 리뷰 후속, WD-1319).
 *
 * <p>같은 IP 에서 여러 아이디로 돌려 보는 비밀번호 스프레이를 감사에서 추적하려면 IP 당 1건이 아니라 <b>창 안에서 처음 보는 아이디마다</b> 한 건을 남기고, 그
 * 행에 창의 거부 건수와 시도한 아이디 표본을 실어야 한다. 운영자 콘솔과 테넌트 로그인이 같은 규칙을 쓰도록 이 클래스로 모았다. 스프링 빈이 아니라 호출 쪽이 {@code
 * new} 로 만들어 쓴다(호출 쪽마다 창이 따로 선다).
 *
 * <p>창은 인스턴스 메모리에만 있다 — 첫 쓰기 후 1분이면 사라지고, 창마다 표본을 들어 무거우므로 상한을 10,000 으로 낮게 둔다. 넘치면 오래된 창이 먼저 빠져 그
 * IP 의 다음 거부가 새 창으로 다시 남을 뿐이다.
 */
public final class IpRejectionSampler {

  /** 한 창에서 남길 서로 다른 아이디의 상한 — 스프레이 추적에는 표본이면 충분하고 행이 끝없이 늘지 않게 한다. */
  public static final int USERNAME_SAMPLE_MAX = 20;

  /** 스냅샷의 창 거부 건수 키(감사 metadata 키 이름 그대로). */
  public static final String MERGED_ATTEMPTS = "mergedAttempts";

  /** 스냅샷의 아이디 표본 키(감사 metadata 키 이름 그대로). 테넌트 행은 이 키를 빼고 남긴다. */
  public static final String ATTEMPTED_USERNAMES = "attemptedUsernames";

  /** IP 키별 1분 창. 창의 첫 쓰기 때 만들어지고 1분 뒤 사라진다. */
  private final Cache<String, Window> windows =
      Caffeine.newBuilder().expireAfterWrite(Duration.ofMinutes(1)).maximumSize(10_000).build();

  /** IP 한 창의 거부 집계 — 건수와 처음 본 순서의 아이디 표본(상한 {@link #USERNAME_SAMPLE_MAX}). */
  private static final class Window {
    private int attempts;
    private final LinkedHashSet<String> usernames = new LinkedHashSet<>();

    /** 거부 한 건을 더한다. 표본에 새로 든 아이디면 같은 잠금 안의 스냅샷을, 아니면 null 을 돌려준다. */
    synchronized Map<String, Object> add(String sampleName) {
      attempts++;
      if (usernames.contains(sampleName) || usernames.size() >= USERNAME_SAMPLE_MAX) {
        return null;
      }
      usernames.add(sampleName);
      // 건수와 표본을 같은 잠금 안에서 떠야 행 metadata 의 두 값이 어긋나지 않는다.
      Map<String, Object> snapshot = new LinkedHashMap<>();
      snapshot.put(MERGED_ATTEMPTS, attempts);
      snapshot.put(ATTEMPTED_USERNAMES, List.copyOf(usernames));
      return snapshot;
    }

    /** 표본에서 아이디를 뺀다(건수는 그대로). */
    synchronized void forget(String sampleName) {
      usernames.remove(sampleName);
    }
  }

  /**
   * 거부 한 건을 IP 창에 더한다.
   *
   * @param ipKey 제한에 걸린 IP 키
   * @param sampleName 표본에 넣을 아이디(감사 행에 실리는 길이로 이미 자른 값)
   * @return 표본에 새로 든 아이디면 {@code {"mergedAttempts": Integer, "attemptedUsernames": List<String>}}
   *     (이 순서의 LinkedHashMap), 이미 본 아이디이거나 상한을 넘은 새 아이디면 null
   */
  public Map<String, Object> add(String ipKey, String sampleName) {
    return windows.get(ipKey, k -> new Window()).add(sampleName);
  }

  /**
   * 기록에 실패한 아이디를 창 표본에서 빼 다음 거부가 다시 쓰게 한다. 창이 이미 사라졌으면 아무것도 하지 않는다.
   *
   * @param ipKey 제한에 걸린 IP 키
   * @param sampleName {@link #add} 에 넘겼던 아이디
   */
  public void forget(String ipKey, String sampleName) {
    Window window = windows.getIfPresent(ipKey);
    if (window != null) {
      window.forget(sampleName);
    }
  }
}
