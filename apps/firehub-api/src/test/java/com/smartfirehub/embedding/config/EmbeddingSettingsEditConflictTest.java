package com.smartfirehub.embedding.config;

import static com.smartfirehub.support.TenantRlsTestSupport.createActiveTenant;
import static com.smartfirehub.support.TenantRlsTestSupport.deleteTenants;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.smartfirehub.embedding.EmbeddingDimension;
import com.smartfirehub.embedding.config.dto.EmbeddingConfigRequest;
import com.smartfirehub.embedding.config.dto.EmbeddingConfigView;
import com.smartfirehub.embedding.reembed.TenantReembedJob;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
import com.smartfirehub.settings.service.SettingsAuditRecorder;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.support.ConcurrentCalls;
import com.smartfirehub.support.IntegrationTestBase;
import java.io.IOException;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * 임베딩 설정 저장의 편집 충돌 — WD-2011.
 *
 * <p>probe 는 MockWebServer 로 실제 HTTP 를 태운다 — 응답 콜백에서 다른 저장을 끼워 넣어 「probe 가 도는 동안의 저장」을 만든다. 클래스 레벨
 * {@code @Transactional} 을 쓰지 않는다 — 저장마다 커밋되어야 다음 저장이 바뀐 시각을 본다.
 */
class EmbeddingSettingsEditConflictTest extends IntegrationTestBase {

  /** 동시 저장 반복 횟수 — 잠금이 없으면 이 안에서 둘 다 통과하는 회차가 나온다. */
  private static final int ROUNDS = 5;

  private static final MockWebServer OLLAMA = startServer();

  private static MockWebServer startServer() {
    MockWebServer s = new MockWebServer();
    try {
      s.start();
    } catch (IOException e) {
      throw new IllegalStateException(e);
    }
    return s;
  }

  @DynamicPropertySource
  static void allowOllama(DynamicPropertyRegistry r) {
    r.add("app.embedding.ollama-allowed-base-urls", () -> OLLAMA.url("/").toString());
  }

  @AfterAll
  static void stopServer() throws IOException {
    OLLAMA.shutdown();
  }

  @Autowired private EmbeddingSettingsService settingsService;
  @Autowired private EmbeddingConfigService configService;
  @Autowired private TenantSettingsRepository tenantSettingsRepository;
  @Autowired private DSLContext dsl;
  @MockitoSpyBean private SettingsAuditRecorder auditRecorder;
  @MockitoBean private TenantReembedJob reembedJob;

  private long tenant;

  /** probe 응답을 돌려주기 직전에 한 번 실행할 일(끼어드는 저장). */
  private volatile Runnable duringProbe;

  @BeforeEach
  void setUp() {
    tenant = createActiveTenant(dsl, "emb-conflict");
    TenantContext.set(tenant);
    duringProbe = null;
    OLLAMA.setDispatcher(
        new Dispatcher() {
          @Override
          public MockResponse dispatch(RecordedRequest request) {
            Runnable intrude = duringProbe;
            duringProbe = null;
            if (intrude != null) {
              // 서버 스레드라 테넌트 컨텍스트를 직접 세운다.
              TenantContext.set(tenant);
              try {
                intrude.run();
              } finally {
                TenantContext.clear();
              }
            }
            return embeddingResponse();
          }
        });
  }

  @AfterEach
  void tearDown() {
    deleteTenants(dsl, tenant);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  @Test
  void 옛_기준으로_저장하면_probe_전에_충돌이고_값이_그대로다() {
    save("first", null);
    Map<String, LocalDateTime> stale = baseline();
    save("other", null);
    clearInvocations(auditRecorder, reembedJob);
    int probes = OLLAMA.getRequestCount();

    assertThatThrownBy(() -> save("mine", stale))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(SettingsService.EDIT_CONFLICT_MESSAGE);

    assertThat(OLLAMA.getRequestCount()).isEqualTo(probes);
    assertThat(storedModel()).isEqualTo("other");
    assertNothingFollowed();
  }

  /** 오래된 화면의 저장이 다른 사유(400)로 가려지지 않는다. */
  @Test
  void 옛_기준이면_형식_검증보다_충돌이_먼저다() {
    save("first", null);

    assertThatThrownBy(() -> save("  ", Map.of())).isInstanceOf(EditConflictException.class);
  }

  @Test
  void probe_도중_끼어든_저장이_있으면_덮어쓰기_요청이어도_충돌이다() {
    save("first", null);
    clearInvocations(auditRecorder, reembedJob);
    duringProbe = () -> storeDirectly("intruder");

    assertThatThrownBy(() -> save("mine", null)).isInstanceOf(EditConflictException.class);

    assertThat(storedModel()).isEqualTo("intruder");
    assertNothingFollowed();
  }

  @Test
  void 첫_등록을_probe_하는_사이_다른_첫_등록이_끝나면_충돌이다() {
    Map<String, LocalDateTime> empty = baseline();
    assertThat(empty).isEmpty();
    duringProbe = () -> storeDirectly("intruder");

    assertThatThrownBy(() -> save("mine", empty)).isInstanceOf(EditConflictException.class);

    assertThat(storedModel()).isEqualTo("intruder");
    assertNothingFollowed();
  }

  /** 처음 등록은 잠글 행이 없다 — 행 잠금만으로는 둘 다 통과한다. */
  @Test
  void 처음_등록이_동시에_들어와도_하나만_성공한다() throws Exception {
    for (int i = 0; i < ROUNDS; i++) {
      tenantSettingsRepository.delete(EmbeddingConfigService.KEY);
      Queue<String> models = new ConcurrentLinkedQueue<>(List.of("left" + i, "right" + i));
      Queue<String> saved = new ConcurrentLinkedQueue<>();

      List<Throwable> outcomes =
          ConcurrentCalls.run(
              2,
              tenant,
              () -> {
                String model = models.remove();
                configService.store(
                    draft(model),
                    EmbeddingDimension.D1024,
                    ProviderHosting.EXTERNAL,
                    Map.of(),
                    null);
                saved.add(model);
              });

      assertThat(saved).as("결과 %s", outcomes).hasSize(1);
      assertThat(outcomes)
          .filteredOn(Objects::nonNull)
          .singleElement()
          .isInstanceOf(EditConflictException.class);
      assertThat(storedModel()).isEqualTo(saved.peek());
    }
  }

  @Test
  void 저장이_돌려준_시각으로_연속_저장되고_조회의_시각과_같다() {
    EmbeddingConfigView first = save("m1", Map.of());
    assertThat(first.updatedAtByKey())
        .containsOnlyKeys(EmbeddingConfigService.KEY)
        .isEqualTo(baseline());

    EmbeddingConfigView second = save("m2", first.updatedAtByKey());
    save("m3", second.updatedAtByKey());

    assertThat(storedModel()).isEqualTo("m3");
  }

  @Test
  void 기준이_없으면_비교하지_않고_덮어쓴다() {
    save("first", null);
    save("mine", null);

    assertThat(storedModel()).isEqualTo("mine");
  }

  @Test
  void 손상된_행은_미설정_모양이지만_시각을_주고_그_기준으로_저장해_복구한다() {
    tenantSettingsRepository.upsert(EmbeddingConfigService.KEY, "{not-json", null);

    EmbeddingConfigView broken = settingsService.view();
    assertThat(broken.configured()).isFalse();
    assertThat(broken.updatedAtByKey()).containsOnlyKeys(EmbeddingConfigService.KEY);
    save("fixed", broken.updatedAtByKey());

    assertThat(storedModel()).isEqualTo("fixed");
  }

  // ---- 헬퍼 ----

  private static MockResponse embeddingResponse() {
    StringBuilder vec = new StringBuilder("[1.0");
    for (int i = 1; i < 1024; i++) vec.append(",0.0");
    vec.append("]");
    return new MockResponse()
        .setHeader("Content-Type", "application/json")
        .setBody("{\"embeddings\":[" + vec + "]}");
  }

  private EmbeddingConfigView save(String model, Map<String, LocalDateTime> expected) {
    return settingsService.save(
        new EmbeddingConfigRequest(
            "OLLAMA", model, OLLAMA.url("/").toString(), null, null, expected),
        null);
  }

  private static EmbeddingConfig draft(String model) {
    return new EmbeddingConfig(
        EmbeddingProviderType.OLLAMA, model, OLLAMA.url("/").toString(), "", 0);
  }

  /** 다른 관리자의 저장 — probe 없이 바로 쓴다. */
  private void storeDirectly(String model) {
    configService.store(draft(model), EmbeddingDimension.D1024, ProviderHosting.EXTERNAL, null);
  }

  private Map<String, LocalDateTime> baseline() {
    return settingsService.view().updatedAtByKey();
  }

  private String storedModel() {
    return settingsService.view().model();
  }

  /** 거부된 저장은 감사도 재임베딩 투입도 남기지 않는다. */
  private void assertNothingFollowed() {
    verify(auditRecorder, never()).embeddingSaved(any(), anyBoolean(), any());
    verify(reembedJob, never()).enqueue(anyLong());
  }
}
