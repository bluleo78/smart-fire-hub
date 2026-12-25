package com.smartfirehub.settings.service;

import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 테넌트 설정의 편집 충돌 판정(WD-1985 의 잠금·비교를 WD-2011 에서 한 곳으로 모음) — 「키별 수정 시각이 화면을 읽을 때와 같은가」를 본다.
 *
 * <p>SettingsService 가 아닌 별도 부품인 이유: AiCredentialService·임베딩 설정도 써야 하는데 AiCredentialService →
 * SettingsService 주입은 순환 의존이다.
 *
 * <p>기준 맵에 키가 없거나 값이 null 이면 「그때 행이 없었다」는 뜻이다 — 비교를 생략하는 것이 아니다. 비교 자체를 생략하려면(덮어쓰기) 호출부가 부르지 않는다.
 */
@Component
@RequiredArgsConstructor
public class TenantSettingsVersionGuard {

  /** 편집 충돌(409 EDIT_CONFLICT) 문구(WD-1985). */
  public static final String EDIT_CONFLICT_MESSAGE =
      "다른 곳에서 이 설정을 먼저 바꿨습니다. 최신 내용을 확인한 뒤 다시 저장하세요.";

  private final TenantSettingsRepository tenantSettingsRepository;
  private final PlatformLocks platformLocks;

  /**
   * 현재 테넌트의 설정 저장·해제를 한 번에 하나씩만 지나가게 한다(트랜잭션 끝까지, 같은 트랜잭션에서 다시 잡아도 된다). 행 잠금이 아닌 이유: 처음 등록할 때는 잠글
   * 행이 없어 동시에 들어온 둘이 모두 통과한다. 비교하지 않는 저장(덮어쓰기)도 잡아야 비교 중인 저장이 그 결과를 본다.
   */
  public void lock() {
    platformLocks.xactLock("tenant-settings:" + TenantContext.require("tenant_settings 저장"));
  }

  /** 지금의 수정 시각(키 → 시각). 행이 있는 키만 담는다 — 컨텍스트가 없으면 빈 맵. */
  public Map<String, LocalDateTime> versions(Collection<String> keys) {
    Map<String, LocalDateTime> versions = new LinkedHashMap<>();
    if (TenantContext.get() == null) return versions;
    // 저장소는 프리픽스(점 앞 이름) 단위로 읽는다.
    keys.stream()
        .map(key -> key.substring(0, key.indexOf('.')))
        .distinct()
        .forEach(
            prefix ->
                tenantSettingsRepository
                    .findStoredByPrefix(prefix)
                    .forEach(
                        (key, stored) -> {
                          if (keys.contains(key)) versions.put(key, stored.updatedAt());
                        }));
    return versions;
  }

  /** 지금 행을 읽어 기준과 비교한다. 저장 트랜잭션에서는 {@link #lock} 뒤에 불러야 비교와 저장 사이에 틈이 없다. */
  public void check(Collection<String> keys, Map<String, LocalDateTime> expected) {
    requireSame(keys, expected, versions(keys));
  }

  /**
   * {@code keys} 각각의 기준 시각과 지금 시각이 같지 않으면 {@link EditConflictException}. {@link
   * EditConflictException#check} 를 쓰지 않는 이유: 그쪽은 기준 null 을 「비교 안 함」으로 보지만 여기서 null 은 「행이 없었다」이다.
   *
   * @param expected 화면이 읽은 기준(null 불가)
   */
  public static void requireSame(
      Collection<String> keys,
      Map<String, LocalDateTime> expected,
      Map<String, LocalDateTime> current) {
    for (String key : keys) {
      if (!Objects.equals(current.get(key), expected.get(key))) {
        throw new EditConflictException(EDIT_CONFLICT_MESSAGE);
      }
    }
  }
}
