package com.smartfirehub.settings.controller;

import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.securitylevel.ai.HostingChangeAuditor;
import com.smartfirehub.securitylevel.ai.HostingDeclarationPolicy;
import com.smartfirehub.settings.dto.AiClassifyCredentialUpsertRequest;
import com.smartfirehub.settings.dto.AiCredentialSaveResponse;
import com.smartfirehub.settings.dto.ClearSettingsRequest;
import com.smartfirehub.settings.dto.OpencodeProbeRequest;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.AiCredentialService.AiClassifyCredentialView;
import com.smartfirehub.settings.service.AiCredentialService.AiCredentialUpsert;
import com.smartfirehub.settings.service.OpencodeProbeService;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * AI 분류(AI_CLASSIFY) 전용 공급자 설정 엔드포인트(#707).
 *
 * <p><b>왜 별도 베이스 경로인가.</b> 기존 {@code /settings/ai-credential} 은 {@code /probe} 가 하위 경로라 {@code
 * /{slot}} 을 끼울 수 없고, 채팅 경로의 계약(DELETE 없음=405)을 바꾸지 않으려고 별도 컨트롤러를 둔다. 네 라우트 모두 {@code ai:settings}
 * — 채팅 자격증명과 같은 등급이다.
 *
 * <p>미설정 = 분류가 AI 에이전트(채팅) 설정을 통째로 쓰는 상태다. DELETE("설정 해제")가 그 상태로 되돌린다.
 */
@RestController
@RequestMapping("/api/v1/settings/ai-classify-credential")
@RequiredArgsConstructor
public class AiClassifyCredentialController {

  private final AiCredentialService aiCredentialService;
  private final OpencodeProbeService opencodeProbeService;
  private final OpencodePutValidator opencodePutValidator;
  private final HostingDeclarationPolicy hostingDeclarationPolicy;
  private final HostingChangeAuditor hostingChangeAuditor;

  /** 화면용 조회 — 미설정이면 {@code configured=false, model=""}. 비밀 값은 싣지 않는다. */
  @GetMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<AiClassifyCredentialView> get() {
    return ResponseEntity.ok(aiCredentialService.readClassify());
  }

  /**
   * 저장. 모델 공백은 opencode 검증보다 먼저 400 으로 끊는다(모델 형식 문구가 먼저 나가면 원인이 흐려진다). opencode 면 채팅과 같은 검증기를 <b>요청
   * 모델</b>과 분류 슬롯으로 돌린다 — SSRF 가드는 apiKey 유무와 무관하게 항상 돈다.
   */
  @PutMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<?> put(
      Authentication authentication, @RequestBody AiClassifyCredentialUpsertRequest request) {
    // 편집 충돌은 형식 검증·프로브보다 먼저 본다(WD-2011). 고정한 시각은 저장에 다시 넘긴다 — 아래의 검증·호스팅 권한 판정 뒤에 끼어든
    // 저장이 있으면 덮어쓰기 요청이어도 409 다.
    Map<String, LocalDateTime> pinned =
        aiCredentialService.pinVersions(AiCredentialSlot.CLASSIFY, request.expectedUpdatedAt());
    if (request.model() == null || request.model().isBlank()) {
      return ResponseEntity.badRequest()
          .body(Map.of("message", AiCredentialService.MSG_CLASSIFY_MODEL_REQUIRED));
    }
    Optional<String> opencodeWarning = Optional.empty();
    if ("opencode".equals(request.agentType())) {
      OpencodePutValidator.ValidationOutcome outcome =
          opencodePutValidator.validate(
              request.payload(),
              request.secret(),
              request.model().trim(),
              AiCredentialSlot.CLASSIFY);
      if (outcome.block().isPresent()) return outcome.block().get();
      opencodeWarning = outcome.warning();
    }
    Long userId = (Long) authentication.getPrincipal();
    AiCredentialUpsert upsert =
        new AiCredentialUpsert(request.agentType(), request.payload(), request.secret());
    // 감사·권한 판정의 "이전 값"은 분류 슬롯에 선언된 값이다(슬롯이 없으면 외부) — 채팅을 따르는 실효 호스팅이 아니다.
    ProviderHosting before = aiCredentialService.hosting(AiCredentialSlot.CLASSIFY);
    // 자체 호스팅으로 올리는 선언은 security:settings 가 필요하다(스펙 §2.6) — 저장 전에 판정한다.
    // 전송 대상(providerId/baseURL)이 바뀌면서 자체 호스팅으로 남는 것도 "올리는" 변경이다(선언 유지 우회 차단).
    AiCredentialService.HostingOutcome outcome =
        aiCredentialService.previewHostingOutcome(AiCredentialSlot.CLASSIFY, upsert);
    hostingDeclarationPolicy.requireChangeAllowed(
        userId, before, outcome.after(), outcome.targetChanged());
    Map<String, LocalDateTime> updatedAtByKey =
        aiCredentialService.saveClassify(upsert, request.model(), pinned, userId);
    // 저장 성공 뒤 저장된 값끼리 비교해 바뀌었을 때만 감사(R3).
    hostingChangeAuditor.recordIfChanged(
        userId,
        HostingChangeAuditor.Slot.CLASSIFY,
        before,
        aiCredentialService.hosting(AiCredentialSlot.CLASSIFY));
    // 저장 직후의 시각을 돌려준다(WD-2011). WD-50: /models 미지원 게이트웨이면 warning 이 함께 실린다.
    return ResponseEntity.ok(
        new AiCredentialSaveResponse(opencodeWarning.orElse(null), updatedAtByKey));
  }

  /**
   * 설정 해제 — 두 키를 함께 지운다. 이미 미설정이어도 204(멱등). 본문에 {@code expectedUpdatedAt} 이 있으면 그사이 바뀐 설정은 지우지 않고
   * 409 EDIT_CONFLICT 로 거부한다(WD-2011).
   */
  @DeleteMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<Void> delete(
      Authentication authentication, @RequestBody(required = false) ClearSettingsRequest request) {
    // 행위자는 해제 감사(WD-465)에 남긴다.
    aiCredentialService.clearClassify(
        request == null ? null : request.expectedUpdatedAt(), (Long) authentication.getPrincipal());
    return ResponseEntity.noContent().build();
  }

  /** opencode 모델 목록. 생략된 apiKey 는 <b>분류 슬롯</b>의 저장 키에서만 채운다. */
  @PostMapping("/probe")
  @RequirePermission("ai:settings")
  public ResponseEntity<Map<String, Object>> probe(@RequestBody OpencodeProbeRequest request) {
    return ResponseEntity.ok(
        OpencodeCredentialValidation.probeBody(
            opencodeProbeService.probe(
                AiCredentialSlot.CLASSIFY, request.baseURL(), request.apiKey())));
  }
}
