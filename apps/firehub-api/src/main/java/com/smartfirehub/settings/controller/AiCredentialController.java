package com.smartfirehub.settings.controller;

import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.securitylevel.ai.HostingChangeAuditor;
import com.smartfirehub.securitylevel.ai.HostingDeclarationPolicy;
import com.smartfirehub.settings.dto.AiCredentialSaveResponse;
import com.smartfirehub.settings.dto.AiCredentialUpsertRequest;
import com.smartfirehub.settings.dto.OpencodeProbeRequest;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.AiCredentialService.AiCredentialUpsert;
import com.smartfirehub.settings.service.AiCredentialService.AiCredentialView;
import com.smartfirehub.settings.service.OpencodeProbeService;
import com.smartfirehub.settings.service.OpencodeProbeService.ProbeResult;
import com.smartfirehub.settings.service.SettingsService;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 테넌트 화면의 AI 자격증명 전용 엔드포인트.
 *
 * <p>{@code ai.credential} 은 하위 필드(secret)에 비밀이 있는 JSON 문서라 범용 {@code /api/v1/settings}(문자열 키·값 전제)
 * 경로에 얹을 수 없다 — {@link AiCredentialService} 클래스 javadoc "왜 SettingsService 가 아닌가" 절 참고. 그래서 이 키
 * 하나만을 위한 별도 컨트롤러가 존재한다.
 *
 * <p><b>권한은 세 라우트(GET/PUT/POST probe) 전부 {@code ai:settings} 다.</b> {@code SettingsController} 가 이미
 * 세운 규칙(조회·저장·연결 테스트가 같은 권한)을 그대로 잇는다 — 프로브도 예외가 아니다. 프로브가 인증된 외부 호출(임의 baseURL 에 Bearer 전송)을 만드는
 * 것은 맞지만, 이미 그 호출을 일으킬 수 있는 사람(=자격증명을 저장할 수 있는 사람)에게 프로브가 새로운 능력을 주는 게 아니다. 다만 "쓰기 권한이 필요하다"(설계서
 * 「권한」 절, Ruling #9)는 요구는 이 권한 하나로 이미 충족된다. ({@code ai:read} 라는 권한 코드 자체는 존재한다 — AI 세션 조회용(V12)이고,
 * 이 컨트롤러가 다루는 {@code ai.credential} 과는 무관한 리소스다. 근거는 {@code ai:read} 부재가 아니라 "이 라우트들이 원래 {@code
 * ai:settings} 하나로 묶여 있었고 그것을 쪼갤 이유가 없었다"는 쪽에 둔다.)
 *
 * <p>{@code DELETE} 는 없다 — 복귀할 플랫폼 기본값이 없으므로 값은 {@code PUT} 으로 덮어쓴다.
 */
@RestController
@RequestMapping("/api/v1/settings/ai-credential")
@RequiredArgsConstructor
public class AiCredentialController {

  private final AiCredentialService aiCredentialService;
  private final OpencodeProbeService opencodeProbeService;
  private final SettingsService settingsService;
  private final OpencodePutValidator opencodePutValidator;
  private final HostingDeclarationPolicy hostingDeclarationPolicy;
  private final HostingChangeAuditor hostingChangeAuditor;

  /** 화면용 조회. {@link AiCredentialService#read} 를 그대로 노출한다 — 미설정이면 {@code configured=false}. */
  @GetMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<AiCredentialView> get() {
    return ResponseEntity.ok(aiCredentialService.read());
  }

  /**
   * 저장. opencode 는 서비스에 넘기기 전에 {@link OpencodePutValidator} 로 몇 가지를 더 검증한다(설계서 "저장 시 검증" 절 — 유형별 필수
   * 필드 자체는 {@link AiCredentialService#save} 가 여전히 지킨다).
   *
   * <p>선택적 {@code model} 은 자격증명과 한 짝으로 검사·저장한다 — {@link
   * SettingsService#saveChatCredential}(WD-778). 빈 {@code model} 은 opencode 검증(프로브)보다 먼저 400 으로
   * 끊는다(분류 PUT 과 같은 이유 — 모델 형식·목록 문구가 먼저 나가면 원인이 흐려진다).
   */
  @PutMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<?> put(
      Authentication authentication, @RequestBody AiCredentialUpsertRequest request) {
    // 편집 충돌은 형식 검증·프로브보다 먼저 본다(WD-2011). 고정한 시각은 저장에 다시 넘긴다 — 아래의 검증·호스팅 권한 판정 뒤에 끼어든
    // 저장이 있으면 덮어쓰기 요청이어도 409 다.
    Map<String, LocalDateTime> pinned =
        aiCredentialService.pinVersions(AiCredentialSlot.CHAT, request.expectedUpdatedAt());
    String requestModel = request.model();
    if (requestModel != null && requestModel.isBlank()) {
      return ResponseEntity.badRequest().body(Map.of("message", SettingsService.MSG_MODEL_BLANK));
    }
    Optional<String> opencodeWarning = Optional.empty();
    if ("opencode".equals(request.agentType())) {
      // 요청이 모델을 실었으면 순환 잠금 완화 없이 엄격하게 본다 — 형식(공급자/모델)·접두가 요청 providerId 와 같아야 한다(WD-778).
      // 네트워크 없이 끊으므로 프로브보다 먼저 둔다. 같은 판정이 저장 트랜잭션 안에서도 한 번 더 돈다(saveChatCredential).
      if (requestModel != null) {
        Optional<OpencodeCredentialValidation.Problem> modelProblem =
            OpencodeCredentialValidation.checkExplicitModel(
                OpencodeCredentialValidation.strOrEmpty(request.payload().get("providerId")),
                requestModel);
        if (modelProblem.isPresent()) {
          return OpencodeCredentialValidation.problemResponse(modelProblem.get());
        }
      }
      // 바뀐 뒤의 짝(실효 모델)으로 검사한다(WD-778). 모델을 생략했을 때만 슬래시 없는 저장 모델을 통과시키는 순환 잠금 완화가
      // 의미를 갖는다 — OpencodeCredentialValidation#checkProviderConsistency 참고.
      OpencodePutValidator.ValidationOutcome outcome =
          opencodePutValidator.validate(
              request.payload(),
              request.secret(),
              settingsService.effectiveChatModel(requestModel),
              AiCredentialSlot.CHAT);
      if (outcome.block().isPresent()) return outcome.block().get();
      opencodeWarning = outcome.warning();
    }
    Long userId = (Long) authentication.getPrincipal();
    AiCredentialUpsert upsert = toUpsert(request);
    ProviderHosting before = aiCredentialService.hosting(AiCredentialSlot.CHAT);
    // 자체 호스팅으로 올리는 선언은 security:settings 가 필요하다(스펙 §2.6) — 저장 전에 판정해 거부 시 아무것도 쓰지 않는다.
    // 전송 대상(providerId/baseURL)이 바뀌면서 자체 호스팅으로 남는 것도 "올리는" 변경이다(선언 유지 우회 차단).
    AiCredentialService.HostingOutcome outcome =
        aiCredentialService.previewHostingOutcome(AiCredentialSlot.CHAT, upsert);
    hostingDeclarationPolicy.requireChangeAllowed(
        userId, before, outcome.after(), outcome.targetChanged());
    // 자격증명(과 실린 경우 ai.model)을 한 트랜잭션으로 저장한다(WD-778).
    Map<String, LocalDateTime> updatedAtByKey =
        settingsService.saveChatCredential(upsert, requestModel, pinned, userId);
    // 저장이 성공한 뒤 저장된 값끼리 비교해 바뀌었을 때만 감사(R3) — 유형 변경으로 외부로 돌아가는 것도 변경이다.
    hostingChangeAuditor.recordIfChanged(
        userId,
        HostingChangeAuditor.Slot.CHAT,
        before,
        aiCredentialService.hosting(AiCredentialSlot.CHAT));
    // 저장 직후의 시각을 돌려준다(WD-2011). WD-50: /models 미지원 게이트웨이면 warning 이 함께 실린다.
    return ResponseEntity.ok(
        new AiCredentialSaveResponse(opencodeWarning.orElse(null), updatedAtByKey));
  }

  /**
   * opencode 모델 목록 조회. 요청 값을 검증 없이 그대로 {@link OpencodeProbeService#probe} 에 전달한다.
   *
   * <p><b>여기서 apiKey 를 직접 해석하지 않는다.</b> {@code apiKey} 생략 시 "저장된 값 재사용" 판정(유형 필터·baseURL 일치 검사 포함)은
   * 이미 {@code OpencodeProbeService}(현재 테넌트 행만 본다, {@code
   * AiCredentialService#tenantOpencodeCredential} 참고)가 구현하고 있다 — 같은 판정을 이 계층에 두 번 두지 않는다.
   */
  @PostMapping("/probe")
  @RequirePermission("ai:settings")
  public ResponseEntity<Map<String, Object>> probe(@RequestBody OpencodeProbeRequest request) {
    ProbeResult result = opencodeProbeService.probe(request.baseURL(), request.apiKey());
    return ResponseEntity.ok(OpencodeCredentialValidation.probeBody(result));
  }

  private static AiCredentialUpsert toUpsert(AiCredentialUpsertRequest request) {
    return new AiCredentialUpsert(request.agentType(), request.payload(), request.secret());
  }
}
