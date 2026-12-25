package com.smartfirehub.embedding.config;

import com.smartfirehub.embedding.EmbeddingDimension;
import com.smartfirehub.embedding.EmbeddingException;
import com.smartfirehub.embedding.EmbeddingFailureLog;
import com.smartfirehub.embedding.EmbeddingProviderFactory;
import com.smartfirehub.embedding.EmbeddingSpace;
import com.smartfirehub.embedding.config.dto.EmbeddingConfigRequest;
import com.smartfirehub.embedding.config.dto.EmbeddingConfigView;
import com.smartfirehub.embedding.config.dto.EmbeddingImpact;
import com.smartfirehub.embedding.config.dto.EmbeddingProbeResponse;
import com.smartfirehub.embedding.reembed.EmbeddingBacklogService;
import com.smartfirehub.embedding.reembed.TenantReembedJob;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.securitylevel.ai.HostingChangeAuditor;
import com.smartfirehub.securitylevel.ai.HostingDeclarationPolicy;
import com.smartfirehub.securitylevel.ai.KnownPublicAiHosts;
import com.smartfirehub.securitylevel.event.EmbeddingHostingChangedEvent;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.SettingsAuditRecorder;
import com.smartfirehub.settings.service.TenantSettingsVersionGuard;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;

/**
 * 설정 화면의 세 동작(연결 테스트·영향도·저장)을 묶는다.
 *
 * <p><b>트랜잭션을 열지 않는다.</b> probe 는 외부 HTTP 라 DB 커넥션을 잡은 채 기다리면 안 된다. 저장 트랜잭션은 {@link
 * EmbeddingConfigService#store} 에만 있다. 서버 저장은 클라이언트가 먼저 잰 차원을 믿지 않고 다시 probe 한다.
 */
@Service
@RequiredArgsConstructor
public class EmbeddingSettingsService {

  private final EmbeddingConfigService configService;
  private final EmbeddingProviderFactory providerFactory;
  private final EmbeddingBacklogService backlogService;
  private final TenantReembedJob reembedJob;
  private final HostingDeclarationPolicy hostingPolicy;
  private final HostingChangeAuditor hostingChangeAuditor;
  private final ApplicationEventPublisher eventPublisher;
  // 임베딩 설정 변경 감사(WD-469) — 공급자·모델·Base URL·API 키·호스팅 중 바뀐 항목 이름만 남긴다.
  private final SettingsAuditRecorder settingsAuditRecorder;

  public EmbeddingConfigView view() {
    return configService.view();
  }

  /** 저장 없이 probe 만. 실패 원인(인증/연결/모델 없음)은 400 으로 그대로 전달한다. */
  public EmbeddingProbeResponse test(EmbeddingConfigRequest req) {
    return new EmbeddingProbeResponse(measure(configService.prepare(req)).size());
  }

  /**
   * 호스팅 판정 → 검증 → probe 로 차원 측정 → 저장 → 호스팅이 바뀌었으면 감사. 자체 호스팅으로 올리는 선언은 security:settings 가 필요하다(스펙
   * §2.6) — 외부 호출(probe) 전에 판정해 거부 시 아무것도 쓰지 않는다. 확실한 공용 AI SaaS 주소의 자체 호스팅 선언은 권한과 무관하게 400 이다
   * (KnownPublicAiHosts — 채팅 자격증명과 같은 규칙).
   *
   * <p>저장된 문서는 처음에 <b>한 번만</b> 읽는다(스냅샷) — 호스팅·대상 변경·키 병합이 같은 시점의 값으로 판정되고, 같은 행을 여러 번 읽지 않는다.
   *
   * <p><b>편집 충돌(WD-2011).</b> 요청 기준({@code expectedUpdatedAt})은 스냅샷을 읽자마자 비교해 오래된 화면의 저장을 검증·probe
   * 전에 끊는다. 저장에는 늘 스냅샷의 시각을 기준으로 넘긴다 — probe 가 도는 동안 끼어든 저장이 있으면 덮어쓰기 요청이어도 409 다(호스팅 판정·키 병합이 옛 값
   * 기준이라 그대로 쓰면 안 된다).
   */
  public EmbeddingConfigView save(EmbeddingConfigRequest req, Long userId) {
    EmbeddingConfigService.StoredDocument stored = configService.readStored();
    if (req.expectedUpdatedAt() != null) {
      TenantSettingsVersionGuard.requireSame(
          EmbeddingConfigService.VERSION_KEYS, req.expectedUpdatedAt(), stored.updatedAtByKey());
    }
    Optional<EmbeddingConfigDocument.Parsed> snapshot = stored.document();
    ProviderHosting before = EmbeddingConfigService.hostingOf(snapshot);
    // 전송 대상(provider·Base URL)이 바뀌는가 — 자체 호스팅 선언은 그 목적지에 대한 것이므로 목적지가 바뀌면 유지하지 않는다.
    boolean targetChanged = EmbeddingConfigService.targetChanged(snapshot, req);
    // 생략 = 대상이 그대로일 때만 기존 선언 유지, 대상이 바뀌면 외부(보수적). 모르는 값은 400.
    ProviderHosting after =
        req.hosting() != null
            ? parseHosting(req.hosting())
            : targetChanged ? ProviderHosting.EXTERNAL : before;
    // 대상이 바뀌면서 자체 호스팅으로 남는 것(명시 선언)도 "올리는" 변경이라 security:settings 가 필요하다.
    hostingPolicy.requireChangeAllowed(userId, before, after, targetChanged);
    if (after == ProviderHosting.SELF_HOSTED) {
      // 명시 선언이든 유지든 결과가 자체 호스팅이면 목적지를 본다 — 공용 SaaS 를 자체 호스팅이라 저장하면 '자체 호스팅 모델만' 등급 데이터가
      // 외부로 나간다. 검증·DNS·probe(외부 호출) 전이라 거부 시 아무것도 쓰지 않는다.
      KnownPublicAiHosts.requireNotKnownPublic(req.baseUrl());
    }
    EmbeddingConfig draft = configService.prepare(req, snapshot);
    EmbeddingDimension dimension = measure(draft);
    EmbeddingConfigView saved =
        configService.store(draft, dimension, after, stored.updatedAtByKey(), userId);
    // 설정 변경 감사(WD-469)는 저장이 성공한 뒤에만 남긴다 — 거부(400/403)·probe 실패는 위에서 던져 여기까지 오지 않는다. 비교 기준은 처음 읽은
    // 스냅샷이고, 바뀐 항목이 없으면(같은 값 재저장) 기록하지 않는다. 스냅샷이 없으면(미설정·손상) 처음 등록으로 본다.
    settingsAuditRecorder.embeddingSaved(
        userId, snapshot.isEmpty(), configService.changedFieldsForAudit(snapshot, draft, after));
    // 저장 성공 뒤에만 감사(R3) — 값이 같으면 기록하지 않는다. store 가 after 를 그대로 쓰므로 다시 읽지 않는다.
    hostingChangeAuditor.recordIfChanged(
        userId, HostingChangeAuditor.Slot.EMBEDDING, before, after);
    if (before != after) {
      // 스펙 §4.3 네 번째 정리 트리거. 실제 저장값 기준(감사와 같은 비교). 정리는 현재 상태 기준 멱등이라 방향과 무관하게 발행한다 —
      // SELF→EXTERNAL 일 때만 실제로 지울 것이 생기고, 반대 방향은 아래 판정식이 재임베딩을 투입한다.
      eventPublisher.publishEvent(new EmbeddingHostingChangedEvent(TenantContext.require()));
    }
    // 판정식 한 규칙(스펙 §3.3-4): 이전 문서와 비교하지 않고, 지금 공간에 없는 벡터가 있으면 투입한다.
    EmbeddingSpace space = new EmbeddingSpace(dimension, draft.model());
    if (backlogService.hasWork(space)) {
      reembedJob.enqueue(TenantContext.require());
    }
    // 저장 트랜잭션에서 읽은 뷰를 돌려준다 — 뒤에 다시 읽으면 남의 저장 시각이 실려 다음 저장이 충돌을 놓친다.
    return saved;
  }

  /** "EXTERNAL"/"SELF_HOSTED" 외 값은 400(채팅 자격증명과 같은 문구). */
  private static ProviderHosting parseHosting(String raw) {
    try {
      return ProviderHosting.valueOf(raw.trim());
    } catch (IllegalArgumentException e) {
      throw new IllegalArgumentException(AiCredentialService.MSG_HOSTING_INVALID);
    }
  }

  /** 그 설정(model, dimension)으로 저장했을 때의 재임베딩 대상 수 — 판정식과 같은 쿼리(확인 창용). */
  public EmbeddingImpact impact(String model, int dimension) {
    EmbeddingSpace space =
        new EmbeddingSpace(EmbeddingDimension.of(dimension), model == null ? "" : model.trim());
    return backlogService.impact(space);
  }

  /** probe 1건 → 지원 차원. 공급자 실패는 원인 문구를 살린 400 으로 바꾼다(전역 핸들러는 EmbeddingException 을 502 로 본다). */
  EmbeddingDimension measure(EmbeddingConfig draft) {
    int measured;
    try {
      measured = providerFactory.probeDimension(draft);
    } catch (EmbeddingException e) {
      // 연결 테스트는 사용자가 직접 누른 것이라 빈도 제한 없이 원인을 한 줄 남긴다. 이미 남긴 예외면 중복을 피한다(WD-873).
      if (!e.isLogged()) EmbeddingFailureLog.warn("연결 테스트", e);
      // provider 문장은 접두어 없는 원인 안내라 여기서 한 번만 붙인다(WD-863).
      throw new IllegalArgumentException("임베딩 연결 테스트 실패: " + e.getMessage(), e);
    }
    return EmbeddingDimension.of(measured);
  }
}
