package com.smartfirehub.settings;

import static com.smartfirehub.support.TenantRlsTestSupport.createActiveTenant;
import static com.smartfirehub.support.TenantRlsTestSupport.deleteTenants;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.settings.dto.ResolvedSettingResponse;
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
 * SMTP 설정 저장의 편집 충돌(낙관적 잠금) — WD-1985.
 *
 * <p>결함: 두 관리자가 「설정 → 이메일」을 함께 열어 두면 나중 저장이 먼저 바뀐 값을 알림 없이 옛 값으로 되돌렸다. 이제 GET 이 주는 키별 수정 시각을 {@code
 * expectedUpdatedAt} 으로 되돌려 보내면, 그사이 하나라도 바뀐(생긴·지워진) 키가 있을 때 {@link EditConflictException} 으로 거부한다.
 * 클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 저장마다 커밋되어야 다음 저장이 바뀐 시각을 본다.
 */
class SmtpSettingsEditConflictTest extends IntegrationTestBase {

  /** 동시 저장 반복 횟수 — 잠금이 없으면 이 안에서 둘 다 통과하는 회차가 나온다. */
  private static final int ROUNDS = 5;

  @Autowired private SettingsService settingsService;
  @Autowired private DSLContext dsl;

  private long tenant;

  @BeforeEach
  void setUp() {
    tenant = createActiveTenant(dsl, "smtp-conflict");
    TenantContext.set(tenant);
  }

  @AfterEach
  void tearDown() {
    deleteTenants(dsl, tenant);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  @Test
  void 다른_관리자가_호스트를_바꾼_뒤_옛_기준으로_저장하면_충돌이고_값이_그대로다() {
    settingsService.updateSettings(sixKeys(), null);
    Map<String, LocalDateTime> stale = baseline();
    settingsService.updateSettings(Map.of("smtp.host", "smtp.new.example.com"), null);

    Map<String, String> mine = sixKeys();
    mine.put("smtp.port", "2525");

    assertThatThrownBy(() -> settingsService.updateSettings(mine, stale, null))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(SettingsService.EDIT_CONFLICT_MESSAGE);
    assertThat(settingsService.getSmtpConfig())
        .containsEntry("smtp.host", "smtp.new.example.com")
        .containsEntry("smtp.port", "587");
  }

  @Test
  void 비밀번호만_바뀌어도_충돌이다() {
    settingsService.updateSettings(sixKeys(), null);
    Map<String, LocalDateTime> stale = baseline();
    settingsService.updateSettings(Map.of("smtp.password", "changed-by-other"), null);

    // 화면은 고치지 않은 비밀번호를 보내지 않는다 — 기준 맵의 키로 잡아야 한다.
    Map<String, String> mine = sixKeys();
    mine.remove("smtp.password");
    mine.put("smtp.port", "2525");

    assertThatThrownBy(() -> settingsService.updateSettings(mine, stale, null))
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getSmtpConfig())
        .containsEntry("smtp.password", "changed-by-other")
        .containsEntry("smtp.port", "587");
  }

  @Test
  void 설정이_해제된_뒤_옛_기준으로_저장하면_충돌이다() {
    settingsService.updateSettings(sixKeys(), null);
    Map<String, LocalDateTime> stale = baseline();
    settingsService.clearSmtpSettings(null, null);

    assertThatThrownBy(() -> settingsService.updateSettings(sixKeys(), stale, null))
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getSmtpConfig()).isEmpty();
  }

  @Test
  void 미설정_기준_빈_맵으로_저장하는_사이_처음_등록되면_충돌이다() {
    Map<String, LocalDateTime> empty = baseline();
    assertThat(empty).isEmpty();
    settingsService.updateSettings(Map.of("smtp.host", "smtp.first.example.com"), null);

    assertThatThrownBy(() -> settingsService.updateSettings(sixKeys(), empty, null))
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getSmtpConfig())
        .containsOnly(Map.entry("smtp.host", "smtp.first.example.com"));
  }

  @Test
  void 최신_기준이면_저장되고_다시_읽은_기준으로_연속_저장도_된다() {
    Map<String, String> values = sixKeys();
    // 빈 사용자 이름은 행이 없다 — 기준에도 없는 칸이 거짓 충돌을 내면 안 된다.
    values.put("smtp.username", "");

    settingsService.updateSettings(values, baseline(), null);
    assertThat(baseline()).containsKey("smtp.host").doesNotContainKey("smtp.username");

    values.put("smtp.port", "2525");
    settingsService.updateSettings(values, baseline(), null);
    values.put("smtp.port", "465");
    settingsService.updateSettings(values, baseline(), null);

    assertThat(settingsService.getSmtpConfig()).containsEntry("smtp.port", "465");
  }

  /** 화면은 저장 뒤 다시 조회하지 않고 저장 응답으로 값과 기준을 맞춘다(리뷰 후속). */
  @Test
  void 저장은_지금_행을_조회와_같게_돌려주고_그_시각이_다음_저장의_기준이_된다() {
    settingsService.updateSettings(sixKeys(), null);
    // 보내지 않은 비밀번호 행도 돌려줘야 다음 저장의 기준이 온전하다.
    Map<String, String> partial = sixKeys();
    partial.remove("smtp.password");
    partial.put("smtp.username", "");

    List<ResolvedSettingResponse> returned =
        settingsService.updateSettings(partial, baseline(), null);

    assertThat(returned).isEqualTo(settingsService.getResolvedByPrefix("smtp"));
    assertThat(returned)
        .extracting(ResolvedSettingResponse::key)
        .contains("smtp.password")
        .doesNotContain("smtp.username");
    assertThat(returned)
        .extracting(ResolvedSettingResponse::value)
        .contains("****")
        .doesNotContain("secret-password");
    partial.put("smtp.port", "2525");
    settingsService.updateSettings(partial, baselineOf(returned), null);
    assertThat(settingsService.getSmtpConfig()).containsEntry("smtp.port", "2525");
  }

  @Test
  void 그사이_바뀐_설정은_옛_기준으로_해제되지_않는다() {
    settingsService.updateSettings(sixKeys(), null);
    Map<String, LocalDateTime> stale = baseline();
    settingsService.updateSettings(Map.of("smtp.password", "changed-by-other"), null);

    assertThatThrownBy(() -> settingsService.clearSmtpSettings(stale, null))
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getSmtpConfig())
        .hasSize(6)
        .containsEntry("smtp.password", "changed-by-other");

    settingsService.clearSmtpSettings(baseline(), null);
    assertThat(settingsService.getSmtpConfig()).isEmpty();
  }

  @Test
  void 이미_해제된_설정은_옛_기준으로_다시_해제해도_성공이다() {
    settingsService.updateSettings(sixKeys(), null);
    Map<String, LocalDateTime> stale = baseline();
    settingsService.clearSmtpSettings(stale, null);

    settingsService.clearSmtpSettings(stale, null);

    assertThat(settingsService.getSmtpConfig()).isEmpty();
  }

  @Test
  void 화면을_읽은_뒤_새로_생긴_칸이_있어도_해제는_충돌이다() {
    Map<String, String> values = sixKeys();
    values.remove("smtp.password");
    settingsService.updateSettings(values, null);
    Map<String, LocalDateTime> stale = baseline();
    settingsService.updateSettings(Map.of("smtp.password", "added-by-other"), null);

    assertThatThrownBy(() -> settingsService.clearSmtpSettings(stale, null))
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getSmtpConfig()).containsEntry("smtp.password", "added-by-other");
  }

  @Test
  void 기준이_없으면_비교하지_않고_덮어쓴다() {
    settingsService.updateSettings(sixKeys(), null);
    settingsService.updateSettings(Map.of("smtp.host", "smtp.new.example.com"), null);

    settingsService.updateSettings(sixKeys(), null, null);

    assertThat(settingsService.getSmtpConfig()).containsEntry("smtp.host", "smtp.old.example.com");
  }

  @Test
  void 같은_기준의_동시_저장은_하나만_성공한다() throws Exception {
    settingsService.updateSettings(sixKeys(), null);
    for (int i = 0; i < ROUNDS; i++) {
      Map<String, LocalDateTime> base = baseline();
      String left = "left" + i + ".example.com";
      String right = "right" + i + ".example.com";

      assertOnlyOneSaved(left, right, base);
    }
  }

  /** 처음 등록은 잠글 행이 없다 — 행 잠금만으로는 둘 다 통과해 먼저 저장한 값이 사라진다. */
  @Test
  void 처음_등록이_동시에_들어와도_하나만_성공한다() throws Exception {
    for (int i = 0; i < ROUNDS; i++) {
      settingsService.clearSmtpSettings(null, null);
      assertOnlyOneSaved("first" + i + ".example.com", "second" + i + ".example.com", Map.of());
    }
  }

  /** 같은 기준으로 두 호스트를 동시에 저장하면 하나만 성공하고, 다른 하나는 충돌이며, 남은 값은 성공한 쪽이다. */
  private void assertOnlyOneSaved(String left, String right, Map<String, LocalDateTime> base)
      throws Exception {
    Queue<String> hosts = new ConcurrentLinkedQueue<>(List.of(left, right));
    Queue<String> saved = new ConcurrentLinkedQueue<>();
    List<Throwable> outcomes =
        ConcurrentCalls.run(
            2,
            tenant,
            () -> {
              String host = hosts.remove();
              settingsService.updateSettings(Map.of("smtp.host", host), base, null);
              saved.add(host);
            });

    assertThat(saved).as("결과 %s", outcomes).hasSize(1);
    assertThat(outcomes)
        .filteredOn(Objects::nonNull)
        .singleElement()
        .isInstanceOf(EditConflictException.class);
    assertThat(settingsService.getSmtpConfig()).containsEntry("smtp.host", saved.peek());
  }

  private static Map<String, String> sixKeys() {
    Map<String, String> values = new LinkedHashMap<>();
    values.put("smtp.host", "smtp.old.example.com");
    values.put("smtp.port", "587");
    values.put("smtp.username", "mailer");
    values.put("smtp.password", "secret-password");
    values.put("smtp.starttls", "true");
    values.put("smtp.from_address", "noreply@example.com");
    return values;
  }

  /** 화면이 GET 응답에서 만드는 기준 — 저장 행이 있는 키의 수정 시각. */
  private Map<String, LocalDateTime> baseline() {
    return baselineOf(settingsService.getResolvedByPrefix("smtp"));
  }

  private static Map<String, LocalDateTime> baselineOf(List<ResolvedSettingResponse> rows) {
    Map<String, LocalDateTime> base = new LinkedHashMap<>();
    for (ResolvedSettingResponse row : rows) {
      assertThat(row.updatedAt()).as(row.key()).isNotNull();
      base.put(row.key(), row.updatedAt());
    }
    return base;
  }
}
