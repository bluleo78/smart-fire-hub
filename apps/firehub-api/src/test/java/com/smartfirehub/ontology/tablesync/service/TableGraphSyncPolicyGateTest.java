package com.smartfirehub.ontology.tablesync.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.embedding.config.EmbeddingConfigService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * 표 그래프 반영 정책 게이트(WD-1833) — 공유 목적 호스팅 규칙(채팅·임베딩 둘 다 자체 호스팅일 때만 자체)과 배경 스레드 동작을 본다. 등급 조합 행렬은
 * {@code TableGraphSyncPolicyRepositoryContractTest} 가 고정한다. 기본 등급: 공개(ALL·ALLOW),
 * 민감(SELF_HOSTED_ONLY·ALLOW), 기밀(SELF_HOSTED_ONLY·DENY).
 */
class TableGraphSyncPolicyGateTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private TableGraphSyncPolicyGate gate;
  @Autowired private TenantSettingsRepository tenantSettings;

  private SecurityFixture fx;
  private long creator;
  private final List<Long> datasets = new ArrayList<>();

  /** 시험 전 설정 원문 — 끝나고 되돌린다. */
  private Optional<String> savedChat;

  private Optional<String> savedEmbedding;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    creator = fx.createUser("tgg");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    savedChat = tenantSettings.findValue(AiCredentialSlot.CHAT.key());
    savedEmbedding = tenantSettings.findValue(EmbeddingConfigService.KEY);
    // 워커는 사용자 문맥이 없는 배경 스레드다.
    SecurityContextHolder.clearContext();
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    restore(AiCredentialSlot.CHAT.key(), savedChat);
    restore(EmbeddingConfigService.KEY, savedEmbedding);
    datasets.forEach(fx::deleteDatasetRow);
    fx.deleteUser(creator);
  }

  private void restore(String key, Optional<String> value) {
    if (value.isPresent()) {
      tenantSettings.upsert(key, value.get(), null);
    } else {
      tenantSettings.delete(key);
    }
  }

  private long dataset(String levelName) {
    long id =
        fx.createDatasetRow(
            "tgg" + System.nanoTime() + "_" + datasets.size(), fx.levelId(levelName), creator);
    datasets.add(id);
    return id;
  }

  private void hosting(String chat, String embedding) {
    tenantSettings.upsert(
        AiCredentialSlot.CHAT.key(),
        "{\"v\":1,\"agentType\":\"opencode\",\"payload\":{\"providerId\":\"corp\","
            + "\"baseURL\":\"http://10.0.0.5/v1\",\"hosting\":\""
            + chat
            + "\"},\"secret\":{}}",
        null);
    tenantSettings.upsert(
        EmbeddingConfigService.KEY,
        "{\"v\":1,\"provider\":\"OLLAMA\",\"model\":\"bge-m3\",\"baseUrl\":\"http://ollama:11434\","
            + "\"dimension\":1024,\"hosting\":\""
            + embedding
            + "\",\"secret\":{\"apiKey\":\"\"}}",
        null);
  }

  @Test
  void 채팅과_임베딩이_모두_자체_호스팅일_때만_자체로_보고_바뀌면_바로_반영한다() {
    long sensitive = dataset("민감");
    long open = dataset("공개");

    hosting("SELF_HOSTED", "SELF_HOSTED");
    assertThat(gate.allowed(sensitive)).isTrue();

    hosting("SELF_HOSTED", "EXTERNAL");
    assertThat(gate.allowed(sensitive)).isFalse();
    assertThat(gate.allowed(open)).isTrue();

    hosting("EXTERNAL", "SELF_HOSTED");
    assertThat(gate.allowed(sensitive)).isFalse();
  }

  @Test
  void 공유가_막힌_등급은_자체_호스팅이어도_불허다() {
    hosting("SELF_HOSTED", "SELF_HOSTED");

    assertThat(gate.allowed(dataset("기밀"))).isFalse();
    assertThat(gate.allowed(-1L)).isFalse();
  }

  @Test
  void 테넌트_문맥이_없으면_예외다() {
    TenantContext.clear();

    assertThatThrownBy(() -> gate.allowed(1L)).isInstanceOf(IllegalStateException.class);
  }
}
