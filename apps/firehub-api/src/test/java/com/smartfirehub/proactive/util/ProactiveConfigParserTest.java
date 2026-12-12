package com.smartfirehub.proactive.util;

import static org.assertj.core.api.Assertions.*;

import com.smartfirehub.proactive.util.ProactiveConfigParser.ChannelConfig;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

class ProactiveConfigParserTest {

  // ---------------------------------------------------------------------------
  // parseChannels - old format
  // ---------------------------------------------------------------------------

  @Test
  void parseOldFormat_channelsAsStringArray() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT", "EMAIL"), "targets", "ALL");
    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(2);
    assertThat(result.get(0).type()).isEqualTo("CHAT");
    assertThat(result.get(0).recipientUserIds()).isEmpty();
    assertThat(result.get(0).recipientEmails()).isEmpty();
    assertThat(result.get(1).type()).isEqualTo("EMAIL");
  }

  @Test
  void parseOldFormat_singleChannel() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT"));
    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(1);
    assertThat(result.get(0).type()).isEqualTo("CHAT");
  }

  // ---------------------------------------------------------------------------
  // parseChannels - new format
  // ---------------------------------------------------------------------------

  @Test
  void parseNewFormat_channelsAsObjectArray() {
    Map<String, Object> chatChannel =
        Map.of("type", "CHAT", "recipientUserIds", List.of(1, 2, 3), "recipientEmails", List.of());
    Map<String, Object> emailChannel =
        Map.of(
            "type", "EMAIL", "recipientUserIds", List.of(), "recipientEmails", List.of("a@b.com"));
    Map<String, Object> config = Map.of("channels", List.of(chatChannel, emailChannel));

    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(2);
    assertThat(result.get(0).type()).isEqualTo("CHAT");
    assertThat(result.get(0).recipientUserIds()).containsExactly(1L, 2L, 3L);
    assertThat(result.get(1).type()).isEqualTo("EMAIL");
    assertThat(result.get(1).recipientEmails()).containsExactly("a@b.com");
  }

  @Test
  void parseNewFormat_withoutOptionalFields() {
    Map<String, Object> chatChannel = new HashMap<>();
    chatChannel.put("type", "CHAT");
    // recipientUserIds and recipientEmails absent
    Map<String, Object> config = Map.of("channels", List.of(chatChannel));

    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(1);
    assertThat(result.get(0).type()).isEqualTo("CHAT");
    assertThat(result.get(0).recipientUserIds()).isEmpty();
    assertThat(result.get(0).recipientEmails()).isEmpty();
  }

  // ---------------------------------------------------------------------------
  // parseChannels - edge cases
  // ---------------------------------------------------------------------------

  /** WD-1480: 채널이 없다는 모든 표기(config null·키 없음·null·빈 목록)는 「작업 주인에게 채팅」 하나로 읽는다. */
  private static void assertDefaultChat(List<ChannelConfig> result) {
    assertThat(result).hasSize(1);
    assertThat(result.get(0).type()).isEqualTo("CHAT");
    assertThat(result.get(0).recipientUserIds()).isEmpty();
    assertThat(result.get(0).recipientEmails()).isEmpty();
    assertThat(result.get(0).attachPdf()).isFalse();
  }

  @Test
  void parseNullConfig_defaultsToChat() {
    assertDefaultChat(ProactiveConfigParser.parseChannels(null));
  }

  @Test
  void parseEmptyConfig_defaultsToChat() {
    assertDefaultChat(ProactiveConfigParser.parseChannels(Map.of()));
  }

  @Test
  void parseEmptyChannelsList_defaultsToChat() {
    Map<String, Object> config = Map.of("channels", List.of());
    assertDefaultChat(ProactiveConfigParser.parseChannels(config));
  }

  @Test
  void parseNullChannelsValue_defaultsToChat() {
    Map<String, Object> config = new HashMap<>();
    config.put("channels", null);
    assertDefaultChat(ProactiveConfigParser.parseChannels(config));
  }

  /** 목록이 아닌 값은 기본값을 붙이지 않는다 — 저장 검증이 막는 입력이라 읽기에서는 자리 항목(type "")이 되어 아무 데도 안 간다(WD-1479). */
  @Test
  void parseNonListChannels_noDefault() {
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of("channels", "CHAT"))).containsExactly("");
  }

  /** type 없는 항목만 있는 목록은 「항목이 있는 목록」이라 기본값이 붙지 않고 자리 항목(type "")이 된다(WD-1478). */
  @Test
  void parseItemsWithoutType_noDefault() {
    Map<String, Object> config =
        Map.of("channels", List.of(Map.of("recipientUserIds", List.of(1L))));
    assertThat(ProactiveConfigParser.getChannelTypes(config)).containsExactly("");
  }

  @Test
  void getChannelTypes_withoutChannels_isChatOnly() {
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of())).containsExactly("CHAT");
  }

  // ---------------------------------------------------------------------------
  // getChannelConfig
  // ---------------------------------------------------------------------------

  @Test
  void getChannelConfig_found() {
    Map<String, Object> chatChannel =
        Map.of("type", "CHAT", "recipientUserIds", List.of(1), "recipientEmails", List.of());
    Map<String, Object> config = Map.of("channels", List.of(chatChannel));

    Optional<ChannelConfig> result = ProactiveConfigParser.getChannelConfig(config, "CHAT");

    assertThat(result).isPresent();
    assertThat(result.get().type()).isEqualTo("CHAT");
  }

  @Test
  void getChannelConfig_notFound() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT"));

    Optional<ChannelConfig> result = ProactiveConfigParser.getChannelConfig(config, "EMAIL");

    assertThat(result).isEmpty();
  }

  // ---------------------------------------------------------------------------
  // getChannelTypes
  // ---------------------------------------------------------------------------

  @Test
  void getChannelTypes_newFormat_returnsTypeStrings() {
    Map<String, Object> chat =
        Map.of("type", "CHAT", "recipientUserIds", List.of(1), "recipientEmails", List.of());
    Map<String, Object> email =
        Map.of(
            "type", "EMAIL", "recipientUserIds", List.of(), "recipientEmails", List.of("a@b.com"));
    Map<String, Object> config = Map.of("channels", List.of(chat, email));

    List<String> types = ProactiveConfigParser.getChannelTypes(config);

    assertThat(types).containsExactly("CHAT", "EMAIL");
  }

  @Test
  void getChannelTypes_oldFormat_returnsStrings() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT", "EMAIL"));

    List<String> types = ProactiveConfigParser.getChannelTypes(config);

    assertThat(types).containsExactly("CHAT", "EMAIL");
  }

  // ---------------------------------------------------------------------------
  // getRecipientUserIds / getRecipientEmails
  // ---------------------------------------------------------------------------

  @Test
  void getRecipientUserIds_emptyArray_returnsEmpty() {
    ChannelConfig cfg = new ChannelConfig("CHAT", List.of(), List.of(), false);
    assertThat(cfg.recipientUserIds()).isEmpty();
  }

  @Test
  void getRecipientEmails_returnsEmails() {
    ChannelConfig cfg = new ChannelConfig("EMAIL", List.of(), List.of("a@b.com", "c@d.com"), false);
    assertThat(cfg.recipientEmails()).containsExactly("a@b.com", "c@d.com");
  }

  // ---------------------------------------------------------------------------
  // attachPdf
  // ---------------------------------------------------------------------------

  @Test
  void parseChannels_reads_attachPdf_true() {
    Map<String, Object> emailChannel = new HashMap<>();
    emailChannel.put("type", "EMAIL");
    emailChannel.put("recipientUserIds", List.of());
    emailChannel.put("recipientEmails", List.of("a@b.com"));
    emailChannel.put("attachPdf", true);
    Map<String, Object> config = Map.of("channels", List.of(emailChannel));

    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(1);
    assertThat(result.get(0).attachPdf()).isTrue();
  }

  @Test
  void parseChannels_defaults_attachPdf_to_false() {
    Map<String, Object> emailChannel = new HashMap<>();
    emailChannel.put("type", "EMAIL");
    emailChannel.put("recipientUserIds", List.of());
    emailChannel.put("recipientEmails", List.of("a@b.com"));
    // attachPdf absent
    Map<String, Object> config = Map.of("channels", List.of(emailChannel));

    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(1);
    assertThat(result.get(0).attachPdf()).isFalse();
  }

  @Test
  void parseChannels_old_format_attachPdf_false() {
    Map<String, Object> config = Map.of("channels", List.of("CHAT", "EMAIL"));

    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(2);
    assertThat(result.get(0).attachPdf()).isFalse();
    assertThat(result.get(1).attachPdf()).isFalse();
  }

  // ---------------------------------------------------------------------------
  // validateEmails / validateEmail
  // ---------------------------------------------------------------------------

  @Test
  void validateEmails_validFormat_noException() {
    assertThatNoException()
        .isThrownBy(
            () -> ProactiveConfigParser.validateEmails(List.of("user@example.com", "a@b.co")));
  }

  @Test
  void validateEmails_invalidFormat_throws() {
    assertThatThrownBy(() -> ProactiveConfigParser.validateEmails(List.of("not-an-email")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("not-an-email");
  }

  @Test
  void validateEmail_null_throws() {
    assertThatThrownBy(() -> ProactiveConfigParser.validateEmail(null))
        .isInstanceOf(IllegalArgumentException.class);
  }

  // ---------------------------------------------------------------------------
  // validateChannelTypes (#594) — 지원되지 않는 전달 채널(SMS 등) 화이트리스트 검증
  // ---------------------------------------------------------------------------

  @Test
  void validateChannelTypes_supportedTypes_noException() {
    assertThatNoException()
        .isThrownBy(
            () -> ProactiveConfigParser.validateChannelTypes(List.of("CHAT", "EMAIL", "WEBHOOK")));
  }

  @Test
  void validateChannelTypes_unsupportedType_throws() {
    assertThatThrownBy(() -> ProactiveConfigParser.validateChannelTypes(List.of("CHAT", "SMS")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("SMS");
  }

  @Test
  void validateChannelTypes_nullList_noException() {
    assertThatNoException().isThrownBy(() -> ProactiveConfigParser.validateChannelTypes(null));
  }

  @Test
  void validateChannelTypes_emptyList_noException() {
    assertThatNoException().isThrownBy(() -> ProactiveConfigParser.validateChannelTypes(List.of()));
  }

  // ---------------------------------------------------------------------------
  // WD-1471: type 정규화
  // ---------------------------------------------------------------------------

  /** WD-1471: 신 형식의 소문자·앞뒤 공백 type 은 읽을 때 대문자로 정규화한다. */
  @Test
  void parseNewFormat_lowercaseAndPaddedType_isNormalized() {
    Map<String, Object> config =
        Map.of(
            "channels", List.of(Map.of("type", " email ", "recipientEmails", List.of("a@b.com"))));

    List<ChannelConfig> result = ProactiveConfigParser.parseChannels(config);

    assertThat(result).hasSize(1);
    assertThat(result.get(0).type()).isEqualTo("EMAIL");
    assertThat(result.get(0).recipientEmails()).containsExactly("a@b.com");
  }

  /** WD-1471: 구 형식(문자열 목록)의 소문자 type 도 같은 규칙으로 정규화한다. */
  @Test
  void parseOldFormat_lowercaseType_isNormalized() {
    Map<String, Object> config = Map.of("channels", List.of("chat", "Email"));

    assertThat(ProactiveConfigParser.parseChannels(config))
        .extracting(ChannelConfig::type)
        .containsExactly("CHAT", "EMAIL");
  }

  /** WD-1471: 소문자로 저장된 설정도 대문자 type 으로 찾는다 — 직접 발송 경로가 설정을 놓치지 않게. */
  @Test
  void getChannelConfig_findsLowercaseConfigByUppercaseType() {
    Map<String, Object> config =
        Map.of("channels", List.of(Map.of("type", "email", "recipientEmails", List.of("a@b.com"))));

    Optional<ChannelConfig> found = ProactiveConfigParser.getChannelConfig(config, "EMAIL");

    assertThat(found).isPresent();
    assertThat(found.get().recipientEmails()).containsExactly("a@b.com");
  }

  /** WD-1471: 실행기가 쓰는 type 목록도 정규화된 값을 돌려준다. */
  @Test
  void getChannelTypes_returnsNormalized() {
    Map<String, Object> config = Map.of("channels", List.of(Map.of("type", "chat")));

    assertThat(ProactiveConfigParser.getChannelTypes(config)).containsExactly("CHAT");
  }

  /** WD-1471: 공백뿐인 type 은 정규화 뒤 비어 채널로 보지 않는다. */
  @Test
  void parseNewFormat_blankType_isKeptAsEmptyType() {
    Map<String, Object> config = Map.of("channels", List.of(Map.of("type", "  ")));

    // WD-1477: 빈 type 은 걸러내지 않는다 — 걸러내면 「channels 없음」(필터 없음)으로 오인된다
    assertThat(ProactiveConfigParser.parseChannels(config))
        .extracting(ChannelConfig::type)
        .containsExactly("");
    assertThat(ProactiveConfigParser.getChannelTypes(config)).containsExactly("");
    // 구 형식도 같다
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of("channels", List.of("  "))))
        .containsExactly("");
  }

  /** WD-1478: 읽을 수 있는 항목이 하나도 없으면 「channels 없음」과 구별되도록 type "" 자리 항목 하나를 남긴다. */
  @Test
  void parse_onlyUnreadableEntries_leavesPlaceholder() {
    Map<String, Object> nullType = new HashMap<>();
    nullType.put("type", null);
    List<Map<String, Object>> noType = List.of(Map.of("recipientUserIds", List.of(10)));
    for (Object channels : List.of(noType, List.of(nullType), List.of(123))) {
      Map<String, Object> config = Map.of("channels", channels);
      assertThat(ProactiveConfigParser.getChannelTypes(config)).containsExactly("");
      assertThat(ProactiveConfigParser.parseChannels(config)).hasSize(1);
    }
    // 읽을 수 있는 항목이 있으면 그것만, channels 없음·빈 목록은 작업 주인의 채팅 하나(WD-1480)
    assertThat(
            ProactiveConfigParser.getChannelTypes(
                Map.of(
                    "channels",
                    List.of(Map.of("type", "CHAT"), Map.of("recipientUserIds", List.of(1))))))
        .containsExactly("CHAT");
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of())).containsExactly("CHAT");
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of("channels", List.of())))
        .containsExactly("CHAT");
  }

  /** WD-1479: 목록이 아닌 channels 는 필터 없음이 아니라 type "" 자리 항목이고, 섞인 형식 목록은 원소마다 읽는다. */
  @Test
  void parse_nonListAndMixedFormats() {
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of("channels", "EMAIL")))
        .containsExactly("");
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of("channels", Map.of("type", "CHAT"))))
        .containsExactly("");
    assertThat(
            ProactiveConfigParser.getChannelTypes(
                Map.of("channels", List.of(Map.of("type", "EMAIL"), "CHAT"))))
        .containsExactly("EMAIL", "CHAT");
    assertThat(
            ProactiveConfigParser.getChannelTypes(
                Map.of("channels", List.of("CHAT", Map.of("type", "EMAIL")))))
        .containsExactly("CHAT", "EMAIL");
    // 읽을 수 없는 원소가 섞여도 읽을 수 있는 것은 남는다
    assertThat(
            ProactiveConfigParser.getChannelTypes(
                Map.of("channels", List.of(Map.of("recipientUserIds", List.of(1)), "CHAT"))))
        .containsExactly("CHAT");
    // channels 키 없음·null 은 작업 주인의 채팅 하나(WD-1480)
    Map<String, Object> nullChannels = new HashMap<>();
    nullChannels.put("channels", null);
    assertThat(ProactiveConfigParser.getChannelTypes(nullChannels)).containsExactly("CHAT");
    assertThat(ProactiveConfigParser.getChannelTypes(Map.of())).containsExactly("CHAT");
  }

  /** WD-1471: 쓰기 검증은 원문으로 한다 — 소문자·빈·공백 type 은 거부하고 정식 표기는 통과한다(읽기만 정규화). */
  /** WD-1471: 저장 검증은 정규화하지 않은 원문으로 대조한다 — 소문자·공백뿐인 type 은 거부, 대문자 정식 표기는 통과. */
  @Test
  void validateConfigChannelTypes_checksRawTypes() {
    Map<String, Object> lower =
        Map.of(
            "channels",
            List.of(
                Map.of(
                    "type", "email", "recipientUserIds", List.of(), "recipientEmails", List.of())));
    assertThatThrownBy(() -> ProactiveConfigParser.validateConfigChannelTypes(lower))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigChannelTypes(
                    Map.of("channels", List.of("CHAT", "  "))))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatCode(
            () ->
                ProactiveConfigParser.validateConfigChannelTypes(
                    Map.of("channels", List.of("CHAT", "EMAIL"))))
        .doesNotThrowAnyException();
  }

  /** WD-1474: 저장 검증은 읽기 경로가 건너뛰는 항목(섞인 형식·type 없음·숫자)도 거부해야 한다 — 조용히 저장되면 안 된다. */
  @Test
  void validateConfigChannelTypes_rejectsMalformedElements() {
    Map<String, Object> noType = new HashMap<>();
    noType.put("recipientEmails", List.of("a@b.com"));
    Map<String, Object> nullType = new HashMap<>();
    nullType.put("type", null);
    List<List<Object>> bad =
        List.of(
            List.of("CHAT", Map.of("type", "SMS")),
            List.of(noType),
            Arrays.asList(1, "SMS"),
            List.of(nullType),
            List.of(Map.of("type", 123)),
            Arrays.asList((Object) null),
            // 지원 type 만으로 섞인 형식 — 읽기에서 둘째 형식의 항목이 조용히 빠진다
            List.of("CHAT", Map.of("type", "EMAIL", "recipientEmails", List.of("x@y.com"))));
    for (List<Object> channels : bad) {
      assertThatThrownBy(
              () -> ProactiveConfigParser.validateConfigChannelTypes(Map.of("channels", channels)))
          .as("channels=%s", channels)
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  /** WD-1474: channels 가 목록이 아니면(문자열·맵) 읽기에서 필터 없음이 되므로 저장에서 거부한다. 키 없음·null 은 통과. */
  @Test
  void validateConfigChannelTypes_rejectsNonListChannels() {
    assertThatThrownBy(
            () -> ProactiveConfigParser.validateConfigChannelTypes(Map.of("channels", "SMS")))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigChannelTypes(
                    Map.of("channels", Map.of("type", "SMS"))))
        .isInstanceOf(IllegalArgumentException.class);
    Map<String, Object> nullChannels = new HashMap<>();
    nullChannels.put("channels", null);
    assertThatCode(() -> ProactiveConfigParser.validateConfigChannelTypes(nullChannels))
        .doesNotThrowAnyException();
  }

  /** WD-1474: 정상 모양(구·신 형식의 지원 type, channels 없음·빈 목록·null config)은 저장 검증이 거부하지 않는다 — 엄격해진 검증이 정상 설정을 막지 않음을 확인한다. */
  @Test
  void validateConfigChannelTypes_acceptsValidShapes() {
    assertThatCode(
            () -> {
              ProactiveConfigParser.validateConfigChannelTypes(
                  Map.of("channels", List.of("CHAT", "EMAIL")));
              ProactiveConfigParser.validateConfigChannelTypes(
                  Map.of("channels", List.of(Map.of("type", "CHAT"), Map.of("type", "WEBHOOK"))));
              ProactiveConfigParser.validateConfigChannelTypes(Map.of());
              ProactiveConfigParser.validateConfigChannelTypes(Map.of("channels", List.of()));
              ProactiveConfigParser.validateConfigChannelTypes(null);
            })
        .doesNotThrowAnyException();
  }

  // ---------------------------------------------------------------------------
  // WD-1476: validateConfigRecipientShapes — 받는 사람 필드 모양 검증
  // ---------------------------------------------------------------------------

  /** WD-1476: recipient 필드가 목록이 아니면 읽기가 없는 것으로 보아 수신자가 조용히 빠지므로(그 전에는 500) 저장 때 400 으로 거부한다. */
  @Test
  void validateConfigRecipientShapes_rejectsNonListFields() {
    // recipientEmails 가 목록이 아닌 문자열
    Map<String, Object> stringEmails = new HashMap<>();
    stringEmails.put("type", "EMAIL");
    stringEmails.put("recipientEmails", "a@b.com");
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigRecipientShapes(
                    Map.of("channels", List.of(stringEmails))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("목록");

    // recipientUserIds 가 목록이 아닌 숫자(7)
    Map<String, Object> numericIds = new HashMap<>();
    numericIds.put("type", "CHAT");
    numericIds.put("recipientUserIds", 7);
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigRecipientShapes(
                    Map.of("channels", List.of(numericIds))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("목록");
  }

  /** WD-1476: 목록 원소 타입이 틀리면 읽기가 원소를 조용히 버려 실행 때 수신자가 빠진다 — 저장 때 400 으로 거부한다. */
  @Test
  void validateConfigRecipientShapes_rejectsWrongElementTypes() {
    // recipientEmails 목록의 원소가 숫자(123)
    Map<String, Object> numericEmails = new HashMap<>();
    numericEmails.put("type", "EMAIL");
    numericEmails.put("recipientEmails", List.of(123));
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigRecipientShapes(
                    Map.of("channels", List.of(numericEmails))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("원소");

    // recipientUserIds 목록의 원소가 문자열("5")
    Map<String, Object> stringIds = new HashMap<>();
    stringIds.put("type", "CHAT");
    stringIds.put("recipientUserIds", List.of("5"));
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigRecipientShapes(
                    Map.of("channels", List.of(stringIds))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("원소");

    // recipientUserIds 경계 — 실수(읽기가 1 로 잘라 다른 사용자가 된다)·불리언·null 원소·long 밖 큰 수·섞인 목록
    List<List<Object>> badIds = new ArrayList<>();
    badIds.add(List.of(1.5));
    badIds.add(List.of(true));
    badIds.add(Arrays.asList((Object) null));
    badIds.add(List.of(new BigInteger("99999999999999999999")));
    badIds.add(List.of(1, "2"));
    for (List<Object> ids : badIds) {
      Map<String, Object> channel = new HashMap<>();
      channel.put("type", "CHAT");
      channel.put("recipientUserIds", ids);
      assertThatThrownBy(
              () ->
                  ProactiveConfigParser.validateConfigRecipientShapes(
                      Map.of("channels", List.of(channel))))
          .as("recipientUserIds=%s", ids)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining("원소");
    }
  }

  /** WD-1476: 필드 부재·명시적 null·빈 목록·구 형식 채널·config/channels 없음·올바른 형태는 기존대로 통과한다. */
  @Test
  void validateConfigRecipientShapes_acceptsAbsentNullAndEmpty() {
    assertThatCode(
            () -> {
              // 필드 없음
              Map<String, Object> absent = new HashMap<>();
              absent.put("type", "CHAT");
              ProactiveConfigParser.validateConfigRecipientShapes(
                  Map.of("channels", List.of(absent)));

              // 명시적 null — Map.of 는 null 값을 거부해 가변 맵으로 만든다
              Map<String, Object> nullField = new HashMap<>();
              nullField.put("type", "EMAIL");
              nullField.put("recipientUserIds", null);
              nullField.put("recipientEmails", null);
              ProactiveConfigParser.validateConfigRecipientShapes(
                  Map.of("channels", List.of(nullField)));

              // 빈 목록
              Map<String, Object> emptyLists = new HashMap<>();
              emptyLists.put("type", "EMAIL");
              emptyLists.put("recipientUserIds", List.of());
              emptyLists.put("recipientEmails", List.of());
              ProactiveConfigParser.validateConfigRecipientShapes(
                  Map.of("channels", List.of(emptyLists)));

              // 구 형식(문자열 목록) 채널 — 받는 사람 필드가 없다
              ProactiveConfigParser.validateConfigRecipientShapes(
                  Map.of("channels", List.of("CHAT")));

              // config null / channels 없음
              ProactiveConfigParser.validateConfigRecipientShapes(null);
              ProactiveConfigParser.validateConfigRecipientShapes(Map.of());

              // 올바른 형태: recipientUserIds=List.of(1,2), recipientEmails=List.of("a@b.com")
              Map<String, Object> valid = new HashMap<>();
              valid.put("type", "CHAT");
              valid.put("recipientUserIds", List.of(1, 2L));
              valid.put("recipientEmails", List.of("a@b.com"));
              ProactiveConfigParser.validateConfigRecipientShapes(
                  Map.of("channels", List.of(valid)));
            })
        .doesNotThrowAnyException();
  }

  // ---------------------------------------------------------------------------
  // WD-1490: attachPdf 모양 검증 + 채널 type 검증 오류 메시지는 값 대신 형식 이름만
  // ---------------------------------------------------------------------------

  /** WD-1490: attachPdf 가 불리언이 아니면("true"·1·목록) 저장 검증이 거부한다 — 조용히 PDF 첨부가 빠지는 것을 막는다. */
  @Test
  void validateConfigForSave_rejectsNonBooleanAttachPdf() {
    for (Object bad : new Object[] {"true", 1, List.of()}) {
      Map<String, Object> channel = new HashMap<>();
      channel.put("type", "EMAIL");
      channel.put("attachPdf", bad);
      assertThatThrownBy(
              () ->
                  ProactiveConfigParser.validateConfigForSave(Map.of("channels", List.of(channel))))
          .as("attachPdf=%s", bad)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining("attachPdf");
    }
  }

  /** WD-1490: attachPdf true·false·키 없음·null 은 통과하고, 구 형식(문자열) 항목에는 해당 없다. */
  @Test
  void validateConfigForSave_acceptsBooleanAbsentAndNullAttachPdf() {
    Map<String, Object> nullPdf = new HashMap<>();
    nullPdf.put("type", "EMAIL");
    nullPdf.put("attachPdf", null);
    assertThatCode(
            () -> {
              ProactiveConfigParser.validateConfigForSave(
                  Map.of("channels", List.of(Map.of("type", "EMAIL", "attachPdf", true))));
              ProactiveConfigParser.validateConfigForSave(
                  Map.of("channels", List.of(Map.of("type", "EMAIL", "attachPdf", false))));
              ProactiveConfigParser.validateConfigForSave(
                  Map.of("channels", List.of(Map.of("type", "EMAIL"))));
              ProactiveConfigParser.validateConfigForSave(Map.of("channels", List.of(nullPdf)));
              ProactiveConfigParser.validateConfigForSave(
                  Map.of("channels", List.of("CHAT", "EMAIL")));
            })
        .doesNotThrowAnyException();
  }

  /** WD-1490: 채널 type 검증 오류 메시지에는 받은 값(아주 긴 문자열·목록·맵)이 실리지 않고 형식 이름만 담긴다. */
  @Test
  void validateConfigChannelTypes_messageCarriesTypeNameNotValue() {
    String huge = "SECRET_PAYLOAD_".repeat(2000);
    // channels 가 목록이 아닌 값: 문자열·맵
    for (Object bad : new Object[] {huge, Map.of("k", huge)}) {
      assertThatThrownBy(
              () -> ProactiveConfigParser.validateConfigChannelTypes(Map.of("channels", bad)))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageNotContaining("SECRET_PAYLOAD_")
          .hasMessageContaining(bad.getClass().getSimpleName());
    }
    // 항목이 문자열도 type 있는 객체도 아님: 긴 목록·긴 맵
    for (Object bad : new Object[] {List.of(huge), Map.of("x", huge)}) {
      assertThatThrownBy(
              () ->
                  ProactiveConfigParser.validateConfigChannelTypes(
                      Map.of("channels", List.of(bad))))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageNotContaining("SECRET_PAYLOAD_")
          .hasMessageContaining(bad.getClass().getSimpleName());
    }
    // 형식 혼합: 목록 전체가 메시지에 실리지 않는다
    assertThatThrownBy(
            () ->
                ProactiveConfigParser.validateConfigChannelTypes(
                    Map.of("channels", List.of("CHAT", Map.of("type", "EMAIL", "note", huge)))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageNotContaining("SECRET_PAYLOAD_");
  }

  /** WD-1490: 지원하지 않는 채널 type 오류 메시지는 긴 값을 40자 + "…" 로 줄여 싣고, 짧은 값은 그대로 싣는다. */
  @Test
  void validateChannelTypes_longUnsupportedTypeIsTruncatedInMessage() {
    String longType = "X".repeat(5000);
    assertThatThrownBy(() -> ProactiveConfigParser.validateChannelTypes(List.of(longType)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("X".repeat(40) + "…")
        .hasMessageNotContaining("X".repeat(41));
    assertThatThrownBy(() -> ProactiveConfigParser.validateChannelTypes(List.of("SMS")))
        .hasMessageContaining("SMS");
  }

  /** WD-1494: 이메일 오류 메시지는 긴 값을 40자 + "…" 로 줄여 싣고(30KB 도 상한 이내), 짧은 값은 그대로 싣는다. */
  @Test
  void validateEmail_긴_값은_메시지에서_줄이고_짧은_값은_그대로_싣는다() {
    String huge = "SECRET_".repeat(5000);
    assertThatThrownBy(() -> ProactiveConfigParser.validateEmail(huge))
        .isInstanceOf(IllegalArgumentException.class)
        .satisfies(e -> assertThat(e.getMessage().length()).isLessThan(200))
        .hasMessageContaining("…")
        .hasMessageNotContaining("SECRET_".repeat(7));
    assertThatThrownBy(() -> ProactiveConfigParser.validateEmail("not-an-email"))
        .hasMessageContaining("not-an-email");
  }

  /** WD-1490·1494 리뷰 후속: 40 은 코드 포인트 기준이라, 40번째에 이모지(서로게이트 쌍)가 걸려도 쌍을 가르지 않는다. */
  @Test
  void validateEmail_줄임_경계의_서로게이트_쌍을_가르지_않는다() {
    // 앞 39자 + 이모지(char 2개) → UTF-16 40 번째에서 자르면 짝 없는 상위 서로게이트가 남는다
    String value = "a".repeat(39) + "\uD83D\uDE00" + "b".repeat(10);
    assertThatThrownBy(() -> ProactiveConfigParser.validateEmail(value))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("a".repeat(39) + "\uD83D\uDE00…")
        .satisfies(
            e ->
                assertThat(e.getMessage().chars().filter(c -> Character.isSurrogate((char) c)).count())
                    .isEqualTo(2));
  }

  /** WD-1494: 저장 검증 경유(recipientEmails)에서도 이메일 값이 줄고 제어문자는 이스케이프된다. */
  @Test
  void validateConfigForSave_이메일_오류는_줄이고_제어문자를_이스케이프한다() {
    Map<String, Object> channel =
        Map.of(
            "type", "EMAIL", "recipientEmails", List.of("a\nb\u001b[31m\u2028" + "Z".repeat(3000)));
    assertThatThrownBy(
            () -> ProactiveConfigParser.validateConfigForSave(Map.of("channels", List.of(channel))))
        .isInstanceOf(IllegalArgumentException.class)
        .satisfies(
            e -> {
              String m = e.getMessage();
              assertThat(m.length()).isLessThan(200);
              assertThat(m).doesNotContain("\n", "\u001b", "\u2028");
              assertThat(m).contains("\\n", "\\u001b", "\\u2028");
            });
  }

  /** WD-1494: 채널 type 의 줄바꿈·ESC·U+2028 은 실제 문자가 아니라 이스케이프 표기로 메시지에 실린다. */
  @Test
  void validateChannelTypes_제어문자는_이스케이프해서_싣는다() {
    assertThatThrownBy(
            () -> ProactiveConfigParser.validateChannelTypes(List.of("S\nM\r\tS\u001b[0m\u2028")))
        .isInstanceOf(IllegalArgumentException.class)
        .satisfies(
            e -> {
              String m = e.getMessage();
              assertThat(m).doesNotContain("\n", "\r", "\t", "\u001b", "\u2028");
              assertThat(m).contains("S\\nM\\r\\tS\\u001b[0m\\u2028");
            });
  }
}
