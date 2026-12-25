package com.smartfirehub.embedding.config;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.apiconnection.service.UrlUtils;
import com.smartfirehub.embedding.EmbeddingDimension;
import com.smartfirehub.embedding.EmbeddingException;
import com.smartfirehub.embedding.EmbeddingSpace;
import com.smartfirehub.embedding.config.dto.EmbeddingConfigRequest;
import com.smartfirehub.embedding.config.dto.EmbeddingConfigView;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
import com.smartfirehub.settings.repository.TenantSettingsRepository.StoredSetting;
import com.smartfirehub.settings.service.TenantSettingsVersionGuard;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 테넌트 임베딩 설정({@code tenant_settings.embedding.config})의 <b>유일한 소유자</b>(#713).
 *
 * <p><b>테넌트 전용.</b> 행이 없거나 테넌트 컨텍스트가 없으면 "미설정"이다 — {@code system_settings} 는 읽지도 쓰지도 않는다(#706 과 같은
 * 방향). 범용 설정 경로는 이 키를 {@code EXTERNAL_OWNER} 로 막는다.
 *
 * <p><b>복호화는 여기서만.</b> 실제 호출용 {@link #resolve} 는 손상을 감추지 않고(fail-closed) 던지고, 화면·병합용 {@link
 * #resolveLenient} 는 손상을 "미설정"으로 보여 관리자가 다시 저장해 복구할 수 있게 한다 ({@code AiCredentialService} 의
 * decryptOrEmpty / Lenient 구분과 같은 이유).
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class EmbeddingConfigService {

  public static final String KEY = "embedding.config";

  /** 편집 충돌 판정 대상 키(WD-2011). */
  static final List<String> VERSION_KEYS = List.of(KEY);

  static final String MSG_MODEL_REQUIRED = "임베딩 모델은 비어있을 수 없습니다";
  static final String MSG_MODEL_TOO_LONG = "임베딩 모델 이름은 100자 이하여야 합니다";
  static final String MSG_API_KEY_REQUIRED = "OpenAI 임베딩 provider 에는 API 키가 필요합니다";
  static final String MSG_BASE_URL_CHANGED = "Base URL 을 바꾸면 API 키를 다시 입력해야 합니다";
  static final String MSG_CORRUPT = "임베딩 설정이 손상됐습니다 (설정 > 임베딩에서 다시 저장하세요)";

  private final TenantSettingsRepository tenantSettingsRepository;
  private final EncryptionService encryptionService;
  private final EmbeddingTargetGuard targetGuard;
  private final TenantSettingsVersionGuard versionGuard;

  /** 실제 호출용 해석(키 복호화). 미설정이면 empty, 손상이면 EmbeddingException(fail-closed). */
  public Optional<EmbeddingConfig> resolve() {
    Optional<String> raw = readRaw();
    if (raw.isEmpty()) return Optional.empty();
    try {
      return Optional.of(toConfig(EmbeddingConfigDocument.parse(raw.get())));
    } catch (RuntimeException e) {
      throw new EmbeddingException(MSG_CORRUPT, e);
    }
  }

  /**
   * 현재 공간(차원, 모델)만 — 복호화하지 않는다. 재임베딩 잡이 배치마다 "설정이 바뀌었나"를 보려고 부르므로 가볍게 둔다. 손상·미지원 차원은 empty(로그만).
   */
  public Optional<EmbeddingSpace> currentSpace() {
    return readRaw()
        .flatMap(
            raw -> {
              try {
                EmbeddingConfigDocument.Parsed p = EmbeddingConfigDocument.parse(raw);
                return Optional.of(
                    new EmbeddingSpace(EmbeddingDimension.of(p.dimension()), p.model()));
              } catch (RuntimeException e) {
                log.warn("{} 문서를 공간으로 해석할 수 없다 — 미설정으로 본다: {}", KEY, e.toString());
                return Optional.empty();
              }
            });
  }

  /** 임베딩 공급자 호스팅 위치. 미설정·손상·값 없음은 외부(기본 외부 — 스펙 §3). 복호화하지 않는다. */
  public ProviderHosting hosting() {
    return hostingOf(readSnapshot());
  }

  /**
   * 저장된 문서를 <b>한 번</b> 읽어 파싱한 스냅샷(복호화 없음, 수정 시각 없음). 호스팅 판정과 관용 해석이 쓴다 — 저장 흐름은 수정 시각까지 필요해 {@link
   * #readStored} 를 쓴다. 미설정·손상은 empty(로그만 — 호스팅은 외부, 대상은 "바뀜"으로 해석된다).
   */
  Optional<EmbeddingConfigDocument.Parsed> readSnapshot() {
    return readRaw().flatMap(EmbeddingConfigService::parseLenient);
  }

  /** 문서와 그 행의 수정 시각(행이 있으면 해석할 수 없어도 시각은 담는다). */
  record StoredDocument(
      Optional<EmbeddingConfigDocument.Parsed> document,
      Map<String, LocalDateTime> updatedAtByKey) {}

  /**
   * {@link #readSnapshot} 에 수정 시각을 더해 <b>한 문장으로</b> 읽는다 — 따로 읽으면 그 사이의 저장 때문에 옛 값에 새 시각이 붙어 편집 충돌을
   * 놓친다(WD-2011). 화면 조회와 저장 흐름이 쓴다.
   */
  StoredDocument readStored() {
    StoredSetting row =
        TenantContext.get() == null
            ? null
            : tenantSettingsRepository
                .findStoredByPrefix(KEY.substring(0, KEY.indexOf('.')))
                .get(KEY);
    if (row == null) return new StoredDocument(Optional.empty(), Map.of());
    return new StoredDocument(parseLenient(row.value()), Map.of(KEY, row.updatedAt()));
  }

  /** 문서 파싱 — 손상은 empty(로그만). */
  private static Optional<EmbeddingConfigDocument.Parsed> parseLenient(String raw) {
    try {
      return Optional.of(EmbeddingConfigDocument.parse(raw));
    } catch (RuntimeException e) {
      log.warn("{} 문서를 해석할 수 없다 — 미설정으로 본다: {}", KEY, e.toString());
      return Optional.empty();
    }
  }

  /** 스냅샷 → 호스팅. 없음·값 없음·모르는 값은 외부(기본 외부). */
  static ProviderHosting hostingOf(Optional<EmbeddingConfigDocument.Parsed> snapshot) {
    return snapshot
        .map(EmbeddingConfigDocument.Parsed::hosting)
        .map(ProviderHosting::fromStored)
        .orElse(ProviderHosting.EXTERNAL);
  }

  /**
   * 요청의 전송 대상(provider, 정규화한 Base URL)이 스냅샷의 저장값과 다른가. 복호화하지 않는다 — 손상된 암호문이 판정을 막지 않게 한다.
   * 미설정·손상·모르는 provider 는 "바뀜"(보수적: 기존 자체 호스팅 선언을 이어받지 않는다). 모델은 목적지를 바꾸지 않으므로 보지 않는다.
   */
  static boolean targetChanged(
      Optional<EmbeddingConfigDocument.Parsed> snapshot, EmbeddingConfigRequest req) {
    EmbeddingProviderType provider;
    try {
      provider = EmbeddingProviderType.parse(req.provider());
    } catch (RuntimeException e) {
      return true;
    }
    String baseUrl = UrlUtils.normalizeBaseUrl(req.baseUrl() == null ? "" : req.baseUrl().trim());
    return snapshot
        .map(
            p ->
                p.provider() != provider
                    || !UrlUtils.normalizeBaseUrl(p.baseUrl().trim()).equals(baseUrl))
        .orElse(true);
  }

  /** 화면용 읽기. 키는 마스킹만 내보낸다(평문·암호문 금지). 행은 한 번만 읽는다(값·호스팅·수정 시각이 같은 시점). */
  public EmbeddingConfigView view() {
    StoredDocument stored = readStored();
    return stored
        .document()
        .flatMap(this::toConfigLenient)
        .map(
            c ->
                new EmbeddingConfigView(
                    true,
                    c.provider().name(),
                    c.model(),
                    c.baseUrl(),
                    c.dimension() > 0 ? c.dimension() : null,
                    c.apiKey().isBlank() ? "" : encryptionService.maskValue(c.apiKey()),
                    hostingOf(stored.document()).name(),
                    stored.updatedAtByKey()))
        .orElseGet(() -> EmbeddingConfigView.notConfigured(stored.updatedAtByKey()));
  }

  /**
   * 요청을 검증하고 저장된 키와 병합한 설정 초안(dimension=0)을 만든다 — 아직 쓰지 않는다. 순서: provider → model → Base URL
   * 가드(형식·SSRF) → 키 병합.
   */
  public EmbeddingConfig prepare(EmbeddingConfigRequest req) {
    return prepareInternal(req, true, this::resolveLenient);
  }

  /** {@link #prepare} 와 같되 키 병합에 이미 읽은 스냅샷을 쓴다(저장 흐름이 같은 행을 다시 읽지 않게). */
  EmbeddingConfig prepare(
      EmbeddingConfigRequest req, Optional<EmbeddingConfigDocument.Parsed> snapshot) {
    return prepareInternal(req, true, () -> snapshot.flatMap(this::toConfigLenient));
  }

  /** 테스트 전용 — SSRF 가드(DNS 해석)만 건너뛰고 {@link #prepare} 와 같은 병합 규칙을 탄다. */
  EmbeddingConfig prepareForTest(EmbeddingConfigRequest req) {
    return prepareInternal(req, false, this::resolveLenient);
  }

  /** {@link #prepare} 본체. {@code checkTarget=false} 는 테스트 전용 경로뿐이다(가드 외 규칙은 동일). */
  private EmbeddingConfig prepareInternal(
      EmbeddingConfigRequest req,
      boolean checkTarget,
      Supplier<Optional<EmbeddingConfig>> storedLenient) {
    EmbeddingProviderType provider = EmbeddingProviderType.parse(req.provider());
    String model = requireModel(req.model());
    String baseUrl = req.baseUrl() == null ? "" : req.baseUrl().trim();
    if (checkTarget) targetGuard.check(provider, baseUrl);
    return merge(provider, model, UrlUtils.normalizeBaseUrl(baseUrl), req.apiKey(), storedLenient);
  }

  /**
   * 편집 충돌을 비교하지 않는 저장 — {@link #store(EmbeddingConfig, EmbeddingDimension, ProviderHosting, Map,
   * Long)} 의 덮어쓰기 진입점. 아래를 같은 객체 안에서 부르므로(프록시를 지나지 않는다) 트랜잭션 경계를 여기에도 둔다.
   */
  @Transactional
  public void store(
      EmbeddingConfig config, EmbeddingDimension dimension, ProviderHosting hosting, Long userId) {
    store(config, dimension, hosting, null, userId);
  }

  /**
   * 측정 차원을 넣어 문서를 저장한다(현재 테넌트 행 하나, 통째 교체). {@code hosting} 은 공급자 호스팅 위치 선언으로 문서 최상위에 같이 쓴다(권한 판정은
   * 호출부 몫). 트랜잭션은 저장 흐름 중 여기에만 있다 — probe(외부 HTTP)는 밖에서 끝난다.
   *
   * <p>설정 잠금 → 수정 시각 비교 → 저장 → 같은 트랜잭션에서 다시 읽기 순서라, 비교와 저장 사이에 다른 저장이 끼지 못하고 돌려주는 시각이 자기 저장의 것이다
   * (WD-2011).
   *
   * @param expectedUpdatedAt 저장을 판정한 시점의 수정 시각. null 이면 비교하지 않고 덮어쓴다
   * @return 저장 직후의 화면용 뷰
   * @throws com.smartfirehub.global.exception.EditConflictException 그사이 설정이 바뀌었을 때(아무것도 쓰지 않는다)
   */
  @Transactional
  public EmbeddingConfigView store(
      EmbeddingConfig config,
      EmbeddingDimension dimension,
      ProviderHosting hosting,
      Map<String, LocalDateTime> expectedUpdatedAt,
      Long userId) {
    TenantContext.require("임베딩 설정 저장");
    versionGuard.lock();
    if (expectedUpdatedAt != null) {
      versionGuard.check(VERSION_KEYS, expectedUpdatedAt);
    }
    String cipher =
        config.apiKey() == null || config.apiKey().isBlank()
            ? ""
            : encryptionService.encrypt(config.apiKey());
    tenantSettingsRepository.upsert(
        KEY,
        EmbeddingConfigDocument.toJson(
            config.provider(),
            config.model(),
            config.baseUrl(),
            dimension.size(),
            cipher,
            hosting.name()),
        userId);
    return view();
  }

  /**
   * 감사용 변경 항목 이름(WD-469). 저장 전 스냅샷과 이번에 저장한 값(초안·호스팅)을 비교해 바뀐 항목의 <b>이름</b>만 고정 순서(provider·model·
   * baseUrl·apiKey·hosting)로 돌려준다 — 감사 문구가 요청마다 흔들리지 않게.
   *
   * <p>스냅샷이 없으면(미설정·손상) 빈 값 기준으로 비교해 처음 채워진 항목을 모은다. API 키는 암호문이 IV 때문에 늘 달라지므로 저장된 값을 복호화해
   * <b>평문</b>으로 비교하고(복호화 실패 = 손상 값을 덮어쓰는 것이라 "바뀜"), 평문은 비교에만 쓰고 밖으로 내보내지 않는다. Base URL 은 옛 문서가
   * 정규화되지 않았을 수 있어 {@link #targetChanged} 와 같은 규칙으로 양쪽을 정규화해 본다. 차원은 모델에서 따라 나오는 측정값이라 보지 않는다.
   */
  List<String> changedFieldsForAudit(
      Optional<EmbeddingConfigDocument.Parsed> snapshot,
      EmbeddingConfig saved,
      ProviderHosting savedHosting) {
    List<String> changed = new ArrayList<>();
    if (snapshot.isEmpty()) {
      // 첫 등록 — 채워진 항목만 싣는다(호스팅은 선언이 외부 기본값과 다를 때만).
      changed.add("provider");
      if (!saved.model().isBlank()) changed.add("model");
      if (!saved.baseUrl().isBlank()) changed.add("baseUrl");
      if (saved.apiKey() != null && !saved.apiKey().isBlank()) changed.add("apiKey");
      if (savedHosting != ProviderHosting.EXTERNAL) changed.add("hosting");
      return changed;
    }
    EmbeddingConfigDocument.Parsed before = snapshot.get();
    if (before.provider() != saved.provider()) changed.add("provider");
    if (!before.model().equals(saved.model())) changed.add("model");
    if (!UrlUtils.normalizeBaseUrl(before.baseUrl().trim())
        .equals(UrlUtils.normalizeBaseUrl(saved.baseUrl().trim()))) {
      changed.add("baseUrl");
    }
    if (!Objects.equals(
        storedApiKeyOrNull(before), Objects.requireNonNullElse(saved.apiKey(), ""))) {
      changed.add("apiKey");
    }
    if (hostingOf(snapshot) != savedHosting) changed.add("hosting");
    return changed;
  }

  /** 감사 비교용 저장된 키 평문(없으면 빈 문자열). 복호화할 수 없으면 null — 무조건 "바뀜"으로 본다. */
  private String storedApiKeyOrNull(EmbeddingConfigDocument.Parsed p) {
    if (p.apiKeyCipher().isBlank()) return "";
    try {
      return encryptionService.decrypt(p.apiKeyCipher());
    } catch (RuntimeException e) {
      return null;
    }
  }

  // ---- 내부 ----

  private static String requireModel(String raw) {
    String model = raw == null ? "" : raw.trim();
    if (model.isEmpty()) throw new IllegalArgumentException(MSG_MODEL_REQUIRED);
    // 벡터 테이블 embedding_model 은 VARCHAR(100) — 넘으면 저장 뒤 쓰기 경로가 22001 로 깨진다.
    if (model.length() > 100) throw new IllegalArgumentException(MSG_MODEL_TOO_LONG);
    return model;
  }

  /**
   * 키 병합. Ollama 는 키를 쓰지 않으므로 항상 빈 값(저장된 OpenAI 키를 Ollama 주소로 보내지 않는다). OpenAI 는 새 키가 있으면 그 값, 없으면
   * <b>provider·Base URL 이 저장된 값과 같을 때만</b> 저장된 키를 쓴다 — 다르면 관리자(또는 CSRF)가 Base URL 만 바꿔 저장된 키를 임의
   * 호스트로 보낼 수 있다(OpencodeProbeService 의 MSG_BASE_URL_MISMATCH 와 같은 규칙).
   */
  private EmbeddingConfig merge(
      EmbeddingProviderType provider,
      String model,
      String baseUrl,
      String submittedKey,
      Supplier<Optional<EmbeddingConfig>> storedLenient) {
    if (provider == EmbeddingProviderType.OLLAMA) {
      return new EmbeddingConfig(provider, model, baseUrl, "", 0);
    }
    if (submittedKey != null && !submittedKey.isBlank()) {
      return new EmbeddingConfig(provider, model, baseUrl, submittedKey.trim(), 0);
    }
    // 저장된 키는 필요할 때만(새 키 없음) 지연 복호화한다 — 손상된 암호문이 다른 판정을 막지 않게.
    EmbeddingConfig stored =
        storedLenient
            .get()
            .filter(c -> c.provider() == EmbeddingProviderType.OPENAI && !c.apiKey().isBlank())
            .orElseThrow(() -> new IllegalArgumentException(MSG_API_KEY_REQUIRED));
    if (!UrlUtils.normalizeBaseUrl(stored.baseUrl()).equals(baseUrl)) {
      throw new IllegalArgumentException(MSG_BASE_URL_CHANGED);
    }
    return new EmbeddingConfig(provider, model, baseUrl, stored.apiKey(), 0);
  }

  /** 관용 해석 — 파싱·복호화 실패를 "미설정"으로(로그만). 화면과 병합 경로 전용. */
  private Optional<EmbeddingConfig> resolveLenient() {
    return readSnapshot().flatMap(this::toConfigLenient);
  }

  /** 파싱된 문서 → 설정(복호화). 복호화 실패는 "미설정"으로(로그만) — resolveLenient 와 같은 관용 규칙. */
  private Optional<EmbeddingConfig> toConfigLenient(EmbeddingConfigDocument.Parsed p) {
    try {
      return Optional.of(toConfig(p));
    } catch (RuntimeException e) {
      log.warn("{} 문서가 손상돼 미설정으로 취급한다: {}", KEY, e.toString());
      return Optional.empty();
    }
  }

  private EmbeddingConfig toConfig(EmbeddingConfigDocument.Parsed p) {
    String apiKey = p.apiKeyCipher().isBlank() ? "" : encryptionService.decrypt(p.apiKeyCipher());
    return new EmbeddingConfig(p.provider(), p.model(), p.baseUrl(), apiKey, p.dimension());
  }

  /** 컨텍스트 없으면 조회하지 않는다(어느 테넌트 값인지 모른다 — 읽을 플랫폼 값도 없다). */
  private Optional<String> readRaw() {
    if (TenantContext.get() == null) return Optional.empty();
    return tenantSettingsRepository.findValue(KEY);
  }
}
