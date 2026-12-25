package com.smartfirehub.settings;

import static com.smartfirehub.support.TenantRlsTestSupport.createActiveTenant;
import static com.smartfirehub.support.TenantRlsTestSupport.deleteTenants;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.settings.model.AiCredential;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.AiCredentialService.AiCredentialUpsert;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.support.ConcurrentCalls;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * AI 에이전트(채팅) 자격증명·AI 분류 저장의 편집 충돌 — WD-2011(이메일 설정 WD-1985 와 같은 규칙).
 *
 * <p>GET·저장이 주는 키별 수정 시각을 기준으로 되돌려 보내면, 그사이 바뀐(생긴·지워진) 키가 있을 때 {@link EditConflictException} 으로
 * 거부한다. 클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 저장마다 커밋되어야 다음 저장이 바뀐 시각을 본다.
 */
class AiCredentialEditConflictTest extends IntegrationTestBase {

  /** 동시 저장 반복 횟수 — 잠금이 없으면 이 안에서 둘 다 통과하는 회차가 나온다. */
  private static final int ROUNDS = 5;

  private static final String CHAT_KEY = AiCredentialSlot.CHAT.key();
  private static final String CLASSIFY_KEY = AiCredentialSlot.CLASSIFY.key();
  private static final String MODEL_KEY = AiCredentialSlot.CLASSIFY_MODEL_KEY;
  private static final String HAIKU = "claude-haiku-4-5";
  private static final String CHAT_MODEL_KEY = "ai.model";

  @Autowired private SettingsService settingsService;
  @Autowired private AiCredentialService aiCredentialService;
  @Autowired private TenantSettingsRepository tenantSettingsRepository;
  @Autowired private DSLContext dsl;

  private long tenant;

  @BeforeEach
  void setUp() {
    tenant = createActiveTenant(dsl, "ai-cred-conflict");
    TenantContext.set(tenant);
  }

  @AfterEach
  void tearDown() {
    deleteTenants(dsl, tenant);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  // ---- 채팅 ----

  @Test
  void 채팅_옛_기준으로_저장하면_충돌이고_자격증명과_모델이_그대로다() {
    saveChat("sk-first", "claude-sonnet-5", null);
    Map<String, LocalDateTime> stale = chatBaseline();
    saveChat("sk-other", "claude-sonnet-5", null);

    assertThatThrownBy(() -> saveChat("sk-mine", HAIKU, stale))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(SettingsService.EDIT_CONFLICT_MESSAGE);
    // 비밀만 다른 저장이었다 — 비밀만 바뀌어도 충돌이다.
    assertThat(chatApiKey()).isEqualTo("sk-other");
    assertThat(settingsService.getValue("ai.model")).contains("claude-sonnet-5");
  }

  @Test
  void 채팅_미설정_기준으로_저장하는_사이_처음_등록되면_충돌이다() {
    Map<String, LocalDateTime> empty = chatBaseline();
    assertThat(empty).isEmpty();
    saveChat("sk-first", null, null);

    assertThatThrownBy(() -> saveChat("sk-mine", null, empty))
        .isInstanceOf(EditConflictException.class);
    assertThat(chatApiKey()).isEqualTo("sk-first");
  }

  @Test
  void 채팅_저장이_돌려준_시각으로_연속_저장되고_조회의_시각과_같다() {
    Map<String, LocalDateTime> first = saveChat("sk-1", null, Map.of());
    assertThat(first).containsOnlyKeys(CHAT_KEY).isEqualTo(chatBaseline());

    Map<String, LocalDateTime> second = saveChat("sk-2", HAIKU, first);
    saveChat("sk-3", null, second);

    assertThat(chatApiKey()).isEqualTo("sk-3");
  }

  @Test
  void 채팅_기준이_없으면_비교하지_않고_덮어쓴다() {
    saveChat("sk-first", null, null);
    saveChat("sk-mine", null, null);

    assertThat(chatApiKey()).isEqualTo("sk-mine");
  }

  @Test
  void 채팅_손상된_행도_시각을_주고_그_기준으로_저장해_복구한다() {
    tenantSettingsRepository.upsert(CHAT_KEY, "{not-json", null);

    assertThat(aiCredentialService.read().configured()).isTrue();
    Map<String, LocalDateTime> base = chatBaseline();
    assertThat(base).containsOnlyKeys(CHAT_KEY);
    saveChat("sk-fixed", null, base);

    assertThat(chatApiKey()).isEqualTo("sk-fixed");
  }

  @Test
  void 채팅_같은_기준의_동시_저장은_하나만_성공한다() throws Exception {
    saveChat("sk-first", null, null);
    for (int i = 0; i < ROUNDS; i++) {
      assertOnlyOneSaved(chatBaseline(), "left" + i, "right" + i, false);
    }
  }

  /** 처음 등록은 잠글 행이 없다 — 행 잠금만으로는 둘 다 통과한다. */
  @Test
  void 채팅_처음_등록이_동시에_들어와도_하나만_성공한다() throws Exception {
    for (int i = 0; i < ROUNDS; i++) {
      tenantSettingsRepository.delete(CHAT_KEY);
      assertOnlyOneSaved(Map.of(), "first" + i, "second" + i, false);
    }
  }

  // ---- 채팅 모델 (WD-2029) ----

  @Test
  void 채팅_모델_기준이_다르면_충돌이고_자격증명도_저장되지_않는다() {
    Map<String, LocalDateTime> base = saveChat("sk-first", HAIKU, null);
    saveModelElsewhere("claude-opus-4-8");

    assertThatThrownBy(() -> saveChat("sk-mine", "claude-sonnet-5", base))
        .isInstanceOf(EditConflictException.class);
    assertThat(chatApiKey()).isEqualTo("sk-first");
    assertThat(settingsService.getValue(CHAT_MODEL_KEY)).contains("claude-opus-4-8");
  }

  @Test
  void 채팅_모델_기준이_null_인데_그사이_처음_저장되면_충돌이다() {
    saveChat("sk-first", null, null);
    Map<String, LocalDateTime> base = withoutModelRow();
    saveModelElsewhere("claude-opus-4-8");

    assertThatThrownBy(() -> saveChat("sk-mine", HAIKU, base))
        .isInstanceOf(EditConflictException.class);
    assertThat(chatApiKey()).isEqualTo("sk-first");
    assertThat(settingsService.getValue(CHAT_MODEL_KEY)).contains("claude-opus-4-8");
  }

  @Test
  void 채팅_모델_기준이_null_이고_여전히_행이_없으면_저장된다() {
    saveChat("sk-first", null, null);

    saveChat("sk-mine", HAIKU, withoutModelRow());

    assertThat(chatApiKey()).isEqualTo("sk-mine");
    assertThat(settingsService.getValue(CHAT_MODEL_KEY)).contains(HAIKU);
  }

  /** 컨트롤러가 검증 전에 고정한 맵에 「모델 행이 없었다」가 남아야, 검증하는 사이 처음 저장된 모델을 저장 때 잡는다. */
  @Test
  void 검증_전에_고정한_시각은_모델_행이_없던_것도_기억한다() {
    saveChat("sk-first", null, null);
    Map<String, LocalDateTime> pinned =
        aiCredentialService.pinVersions(AiCredentialSlot.CHAT, withoutModelRow());
    saveModelElsewhere("claude-opus-4-8");

    assertThatThrownBy(() -> saveChat("sk-mine", HAIKU, pinned))
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getValue(CHAT_MODEL_KEY)).contains("claude-opus-4-8");
  }

  /** 열려 있던 옛 화면은 모델 기준을 보내지 않는다. */
  @Test
  void 채팅_기준에_모델_키가_없으면_모델은_비교하지_않는다() {
    saveChat("sk-first", HAIKU, null);
    Map<String, LocalDateTime> base = chatBaseline();
    saveModelElsewhere("claude-opus-4-8");

    saveChat("sk-mine", "claude-sonnet-5", base);

    assertThat(chatApiKey()).isEqualTo("sk-mine");
    assertThat(settingsService.getValue(CHAT_MODEL_KEY)).contains("claude-sonnet-5");
  }

  @Test
  void 채팅_모델을_실은_저장은_모델의_새_시각도_돌려줘_이어서_저장된다() {
    Map<String, LocalDateTime> first = saveChat("sk-1", HAIKU, Map.of());
    assertThat(first).containsOnlyKeys(CHAT_KEY, CHAT_MODEL_KEY);

    Map<String, LocalDateTime> second = saveChat("sk-2", "claude-sonnet-5", first);

    assertThat(chatApiKey()).isEqualTo("sk-2");
    assertThat(saveChat("sk-3", null, second)).containsOnlyKeys(CHAT_KEY);
  }

  // ---- 분류 ----

  @Test
  void 분류_비밀만_바뀌어도_옛_기준_저장은_충돌이고_값이_그대로다() {
    saveClassify("sk-first", null);
    Map<String, LocalDateTime> stale = classifyBaseline();
    saveClassify("sk-other", null);

    assertThatThrownBy(() -> saveClassify("sk-mine", stale))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(SettingsService.EDIT_CONFLICT_MESSAGE);
    assertThat(classifyApiKey()).isEqualTo("sk-other");
  }

  @Test
  void 분류_모델만_바뀌어도_충돌이다() {
    saveClassify("sk-first", null);
    Map<String, LocalDateTime> stale = classifyBaseline();
    tenantSettingsRepository.upsert(MODEL_KEY, "claude-sonnet-5", null);

    assertThatThrownBy(() -> saveClassify("sk-mine", stale))
        .isInstanceOf(EditConflictException.class);
    assertThat(aiCredentialService.readClassify().model()).isEqualTo("claude-sonnet-5");
    assertThat(classifyApiKey()).isEqualTo("sk-first");
  }

  @Test
  void 분류_미설정_기준으로_저장하는_사이_처음_등록되면_충돌이다() {
    Map<String, LocalDateTime> empty = classifyBaseline();
    assertThat(empty).isEmpty();
    saveClassify("sk-first", null);

    assertThatThrownBy(() -> saveClassify("sk-mine", empty))
        .isInstanceOf(EditConflictException.class);
    assertThat(classifyApiKey()).isEqualTo("sk-first");
  }

  @Test
  void 분류_저장이_돌려준_시각으로_연속_저장되고_조회의_시각과_같다() {
    Map<String, LocalDateTime> first = saveClassify("sk-1", Map.of());
    assertThat(first).containsOnlyKeys(CLASSIFY_KEY, MODEL_KEY).isEqualTo(classifyBaseline());

    saveClassify("sk-3", saveClassify("sk-2", first));

    assertThat(classifyApiKey()).isEqualTo("sk-3");
  }

  @Test
  void 분류_기준이_없으면_비교하지_않고_덮어쓴다() {
    saveClassify("sk-first", null);
    saveClassify("sk-mine", null);

    assertThat(classifyApiKey()).isEqualTo("sk-mine");
  }

  @Test
  void 분류_그사이_바뀐_설정은_옛_기준으로_해제되지_않고_최신_기준으로는_해제된다() {
    saveClassify("sk-first", null);
    Map<String, LocalDateTime> stale = classifyBaseline();
    saveClassify("sk-other", null);

    assertThatThrownBy(() -> aiCredentialService.clearClassify(stale, null))
        .isInstanceOf(EditConflictException.class);
    assertThat(classifyApiKey()).isEqualTo("sk-other");
    assertThat(tenantSettingsRepository.findValue(MODEL_KEY)).contains(HAIKU);

    aiCredentialService.clearClassify(classifyBaseline(), null);
    assertThat(aiCredentialService.readClassify().configured()).isFalse();
    assertThat(classifyBaseline()).isEmpty();
  }

  @Test
  void 분류_이미_해제됐으면_옛_기준으로_다시_해제해도_성공이다() {
    saveClassify("sk-first", null);
    Map<String, LocalDateTime> stale = classifyBaseline();
    aiCredentialService.clearClassify(stale, null);

    aiCredentialService.clearClassify(stale, null);

    assertThat(aiCredentialService.readClassify().configured()).isFalse();
  }

  @Test
  void 분류_손상된_행도_시각을_주고_그_기준으로_저장해_복구한다() {
    tenantSettingsRepository.upsert(CLASSIFY_KEY, "{not-json", null);

    assertThat(aiCredentialService.readClassify().configured()).isTrue();
    Map<String, LocalDateTime> base = classifyBaseline();
    assertThat(base).containsOnlyKeys(CLASSIFY_KEY);
    saveClassify("sk-fixed", base);

    assertThat(classifyApiKey()).isEqualTo("sk-fixed");
  }

  @Test
  void 분류_같은_기준의_동시_저장은_하나만_성공한다() throws Exception {
    saveClassify("sk-first", null);
    for (int i = 0; i < ROUNDS; i++) {
      assertOnlyOneSaved(classifyBaseline(), "left" + i, "right" + i, true);
    }
  }

  @Test
  void 분류_처음_등록이_동시에_들어와도_하나만_성공한다() throws Exception {
    for (int i = 0; i < ROUNDS; i++) {
      aiCredentialService.clearClassify(null, null);
      assertOnlyOneSaved(Map.of(), "first" + i, "second" + i, true);
    }
  }

  // ---- 헬퍼 ----

  /** 같은 기준으로 두 키를 동시에 저장하면 하나만 성공하고, 다른 하나는 충돌이며, 남은 값은 성공한 쪽이다. */
  private void assertOnlyOneSaved(
      Map<String, LocalDateTime> base, String left, String right, boolean classify)
      throws Exception {
    Queue<String> keys = new ConcurrentLinkedQueue<>(List.of(left, right));
    Queue<String> saved = new ConcurrentLinkedQueue<>();
    List<Throwable> outcomes =
        ConcurrentCalls.run(
            2,
            tenant,
            () -> {
              String apiKey = keys.remove();
              if (classify) saveClassify(apiKey, base);
              else saveChat(apiKey, null, base);
              saved.add(apiKey);
            });

    assertThat(saved).as("결과 %s", outcomes).hasSize(1);
    assertThat(outcomes)
        .filteredOn(Objects::nonNull)
        .singleElement()
        .isInstanceOf(EditConflictException.class);
    assertThat(classify ? classifyApiKey() : chatApiKey()).isEqualTo(saved.peek());
  }

  /** 다른 관리자가 동작 설정 탭에서 모델만 바꾼 상황. */
  private void saveModelElsewhere(String model) {
    settingsService.updateSettings(Map.of(CHAT_MODEL_KEY, model), null);
  }

  /** 모델 행이 없을 때 화면이 보내는 기준 — 키는 있고 값이 null. */
  private Map<String, LocalDateTime> withoutModelRow() {
    Map<String, LocalDateTime> base = new LinkedHashMap<>(chatBaseline());
    base.put(CHAT_MODEL_KEY, null);
    return base;
  }

  private static AiCredentialUpsert sdk(String apiKey) {
    return new AiCredentialUpsert("sdk", Map.of(), Map.of("apiKey", apiKey));
  }

  private Map<String, LocalDateTime> saveChat(
      String apiKey, String model, Map<String, LocalDateTime> expected) {
    return settingsService.saveChatCredential(sdk(apiKey), model, expected, null);
  }

  private Map<String, LocalDateTime> saveClassify(
      String apiKey, Map<String, LocalDateTime> expected) {
    return aiCredentialService.saveClassify(sdk(apiKey), HAIKU, expected, null);
  }

  private Map<String, LocalDateTime> chatBaseline() {
    return aiCredentialService.read().updatedAtByKey();
  }

  private Map<String, LocalDateTime> classifyBaseline() {
    return aiCredentialService.readClassify().updatedAtByKey();
  }

  private String chatApiKey() {
    return ((AiCredential.Sdk) aiCredentialService.resolve()).apiKey();
  }

  private String classifyApiKey() {
    return ((AiCredential.Sdk) aiCredentialService.resolve(AiCredentialSlot.CLASSIFY)).apiKey();
  }
}
