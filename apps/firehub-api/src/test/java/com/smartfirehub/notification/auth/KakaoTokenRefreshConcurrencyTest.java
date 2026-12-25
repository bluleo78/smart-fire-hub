package com.smartfirehub.notification.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.notification.BoundChannel.RefreshResult;
import com.smartfirehub.notification.ChannelType;
import com.smartfirehub.notification.channels.kakao.KakaoApiClient;
import com.smartfirehub.notification.channels.kakao.KakaoInvalidGrantException;
import com.smartfirehub.notification.repository.UserChannelBinding;
import com.smartfirehub.notification.repository.UserChannelBindingRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import tools.jackson.databind.json.JsonMapper;

/**
 * 겹친 카카오 토큰 갱신(WD-2024) — 실제 DB 잠금으로 확인한다.
 *
 * <p>가짜 카카오는 refresh token 을 한 번만 받아 주고 새 값으로 바꾼다(실제 카카오가 새 refresh token 을 줄 때와 같다). 두 번째로 같은 토큰을
 * 받으면 invalid_grant 다.
 */
class KakaoTokenRefreshConcurrencyTest extends IntegrationTestBase {

  @Autowired private UserChannelBindingRepository bindingRepo;
  @Autowired private EncryptionService encryption;
  @Autowired private PlatformLocks locks;
  @Autowired private PlatformTransactionManager transactionManager;
  @Autowired private DSLContext dsl;

  private Long userId;

  @AfterEach
  void cleanUp() {
    inTenantFixture(
        () -> {
          dsl.execute("delete from user_channel_binding where user_id = ?", userId);
          TenantRlsTestSupport.deleteUser(dsl, userId);
        });
  }

  @Test
  @DisplayName("두 발송이 동시에 갱신해도 카카오는 한 번만 부르고 둘 다 새 토큰을 쓴다")
  void concurrentRefresh_callsKakaoOnceAndBothSucceed() throws Exception {
    userId = inTenantFixture(() -> TenantRlsTestSupport.insertUser(dsl, "kakao-refresh-"));
    Instant now = Instant.now();
    bindingRepo.upsert(
        new UserChannelBinding(
            null,
            userId,
            ChannelType.KAKAO,
            null,
            null,
            null,
            encryption.encrypt("old-access"),
            encryption.encrypt("old-refresh"),
            now.minusSeconds(60),
            "ACTIVE",
            null,
            now,
            now));
    UserChannelBinding stale = bindingRepo.findActive(userId, ChannelType.KAKAO).orElseThrow();

    KakaoApiClient kakao = mock(KakaoApiClient.class);
    AtomicBoolean used = new AtomicBoolean();
    when(kakao.refresh(eq("old-refresh"), any(), any()))
        .thenAnswer(
            inv -> {
              if (used.getAndSet(true)) {
                throw new KakaoInvalidGrantException();
              }
              // 토큰을 바꿔 준 뒤 저장하기까지의 틈 — 겹친 쪽이 이 사이에 거절당하던 자리다.
              Thread.sleep(500);
              return JsonMapper.builder()
                  .build()
                  .createObjectNode()
                  .put("access_token", "new-access")
                  .put("refresh_token", "new-refresh")
                  .put("expires_in", 21599L);
            });
    KakaoOAuthService service =
        new KakaoOAuthService(kakao, bindingRepo, encryption, locks, transactionManager);

    CyclicBarrier start = new CyclicBarrier(2);
    Callable<RefreshResult> refresh =
        () -> {
          start.await(10, TimeUnit.SECONDS);
          return TenantContext.runScopedGet(DEFAULT_TEST_TENANT_ID, () -> service.refresh(stale));
        };
    try (var pool = Executors.newFixedThreadPool(2)) {
      for (var future : pool.invokeAll(List.of(refresh, refresh))) {
        assertThat(future.get())
            .isInstanceOfSatisfying(
                RefreshResult.Refreshed.class,
                r ->
                    assertThat(encryption.decrypt(r.binding().accessTokenEnc()))
                        .isEqualTo("new-access"));
      }
    }

    verify(kakao, times(1)).refresh(any(), any(), any());
    UserChannelBinding saved = bindingRepo.findActive(userId, ChannelType.KAKAO).orElseThrow();
    assertThat(encryption.decrypt(saved.refreshTokenEnc())).isEqualTo("new-refresh");
  }
}
