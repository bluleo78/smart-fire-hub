package com.smartfirehub.settings.controller;

import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.settings.dto.ClearSmtpSettingsRequest;
import com.smartfirehub.settings.dto.ResolvedSettingResponse;
import com.smartfirehub.settings.dto.UpdateSettingsRequest;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.settings.service.SmtpFailureMessages;
import com.smartfirehub.settings.service.SmtpMailSenders;
import jakarta.validation.Valid;
import java.util.List;
import java.util.Map;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/settings")
@RequiredArgsConstructor
public class SettingsController {

  private final SettingsService settingsService;

  /**
   * 테넌트 화면용 설정 조회. <b>해석된</b> 값(오버라이드가 있으면 그 값)과 함께 {@code overridden}/{@code tenantEditable} 플래그를
   * 돌려준다. {@code prefix=smtp} 는 워크스페이스가 저장한 키만 나온다 — 미설정이면 빈 목록이다(#712).
   *
   * <p>P7-b 이전에는 {@code getByPrefix} 를 불러 <b>플랫폼 기본값만</b> 돌려줬다. 그대로 두면 테넌트가 오버라이드를 저장한 뒤 화면을 다시 불러도
   * 예전 값이 그대로 보여서 <b>저장이 아무 일도 하지 않은 것처럼</b> 보인다 — 쓰기 경로만 고치고 읽기 경로를 잊으면 생기는 어긋남이다.
   *
   * <p>엔드포인트를 새로 만들지 않고 이 자리를 교체한 이유: 소비자가 web 설정 화면 하나뿐이다. 대신 응답 형태가 바뀌므로 web 의 타입 정의와 Playwright
   * 스펙이 함께 바뀐다.
   */
  @GetMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<List<ResolvedSettingResponse>> getSettings(@RequestParam String prefix) {
    return ResponseEntity.ok(settingsService.getResolvedByPrefix(prefix));
  }

  // GET /ai-api-key 는 P7-b Task 7 에서 삭제했다. ai:settings 를 가진 테넌트 관리자에게
  // ai.api_key 복호화 평문을 그대로 돌려주던 경로인데, P7-b 가 ai.api_key 를 플랫폼 소유로
  // 확정하므로 그대로 두면 "테넌트 관리자가 플랫폼 자격증명을 평문으로 읽는다"가 된다.
  // 다른 모든 읽기 경로는 maskSecret 을 지나 **** 만 내보내는데 여기만 예외였다.
  // 소비자는 없었다(web 의 #ai-api-key 는 입력 필드 HTML id, ai-agent 는 역호출 구조를 이미 버렸다).
  // 키가 설정됐는지 여부가 필요하면 GET /settings?prefix=ai 의 마스킹된 값으로 판별한다.

  @PutMapping
  @RequirePermission("ai:settings")
  public ResponseEntity<List<ResolvedSettingResponse>> updateSettings(
      Authentication authentication, @Valid @RequestBody UpdateSettingsRequest request) {
    Long userId = (Long) authentication.getPrincipal();
    // expectedUpdatedAt 이 있으면 그사이 바뀐 설정은 409 EDIT_CONFLICT 로 거부한다(WD-1985).
    // 저장 직후의 행을 GET 과 같은 모양으로 돌려준다 — 화면이 다시 조회하다 실패해 자기 저장과 충돌하는 일이 없게 한다.
    return ResponseEntity.ok(
        settingsService.updateSettings(request.settings(), request.expectedUpdatedAt(), userId));
  }

  /**
   * 워크스페이스 SMTP 설정 해제(#712) — SMTP 6키(발신자 주소 포함)를 한 번에 지운다. <b>멱등</b>이라 이미 미설정이어도 204 다. 권한은 같은 탭의
   * 저장·테스트와 같은 {@code ai:settings} 다.
   *
   * <p>이 자리에 있던 {@code DELETE /overrides/{key}}(키 하나를 지워 플랫폼 값으로 되돌리기)는 삭제했다. SMTP 에 플랫폼 값이 없어져
   * "되돌리기"가 성립하지 않고, 유일한 다른 대상이던 AI 동작 키는 화면에서 키별 해제를 부르지 않는다(사용처 0). 묶음 해제는 이 엔드포인트 하나로 한다.
   *
   * <p>본문에 {@code expectedUpdatedAt} 이 있으면 저장과 같게 비교해, 그사이 바뀐 설정은 지우지 않고 409 EDIT_CONFLICT 로
   * 거부한다(WD-1985).
   */
  @DeleteMapping("/smtp")
  @RequirePermission("ai:settings")
  public ResponseEntity<Void> clearSmtpSettings(
      Authentication authentication,
      @RequestBody(required = false) ClearSmtpSettingsRequest request) {
    // 행위자는 해제 감사(WD-465)에 남긴다.
    settingsService.clearSmtpSettings(
        request == null ? null : request.expectedUpdatedAt(), (Long) authentication.getPrincipal());
    return ResponseEntity.noContent().build();
  }

  // GET /smtp 는 삭제했다(P7-c1). 이 라우트는 `getByPrefix("smtp")` 를 돌려줬는데 그 경로는
  // <b>테넌트 오버라이드 해석기를 타지 않는다</b> — Task 3 가 발송 경로(getSmtpConfig)를 해석기로
  // 옮긴 뒤로는 "메일은 테넌트 값으로 나가는데 화면은 플랫폼 값을 보여주는" 어긋남을 만드는
  // 라우트가 됐다. 유일한 소비자였던 web SMTP 탭이 GET /settings?prefix=smtp(해석 + 플래그)로
  // 옮겨가 소비자도 0이 됐다. "아무도 안 쓰면서 틀린 값을 주는 경로"를 남기면 다음 호출자가
  // 조용히 그 값을 믿는다 — PUT /smtp 를 지울 때와 같은 이유로 구조에서 없앤다.
  //
  // PUT /smtp 도 삭제돼 있다(P7-b). SMTP 6키가 전부 플랫폼 소유이던 시절 테넌트 평면에서 항상
  // 거부였고, "항상 던지는 서비스 메서드 + 그것을 부르는 라우트"는 거부를 런타임 예외로만 남긴다.
  // 지금 SMTP 쓰기는 다른 키들과 같은 PUT /settings(테넌트)뿐이다 — #712 로 플랫폼 평면이 없어졌다.
  //
  // POST /smtp/test 는 남는다 — 값을 노출하지 않는 진단 액션이고 저장된 설정으로 접속한다.

  /**
   * SMTP 연결 테스트. <b>권한은 이 컨트롤러의 나머지 라우트와 같은 {@code ai:settings} 다.</b>
   *
   * <p>P7-c1 이전에는 이 라우트만 {@code settings:write} 를 요구했다. 당시에는 SMTP 쓰기가 {@code PUT /settings/smtp}(같은
   * 권한)였으므로 짝이 맞았는데, Task 4 가 SMTP 쓰기를 {@code PUT /settings}({@code ai:settings})로 옮기면서 <b>같은 탭의
   * 저장과 테스트가 서로 다른 권한을 요구하게</b> 됐다. 두 권한 모두 오늘은 ADMIN 롤에만 시드돼 있지만(V16/V42) 롤은 런타임에 편집 가능하므로, {@code
   * ai:settings} 만 가진 롤은 SMTP 자격증명을 저장해 놓고 바로 옆 "연결 테스트" 버튼에서 403 을 받는다.
   *
   * <p>테스트 쪽을 저장 쪽에 맞춘다(그 반대가 아니다). 이 라우트가 하는 일은 <b>방금 저장한 값으로 접속해 보는 것</b>이고, 저장할 수 있는 사람은 이미 그
   * 접속을 발송으로 일으킬 수 있다 — 즉 {@code ai:settings} 보유자에게 새로 생기는 능력이 없다. 반대로 {@code settings:write} 만 가진
   * 롤은 이 탭을 <b>열지도</b> 못한다({@code GET} 이 {@code ai:settings} 를 요구한다).
   */
  @PostMapping("/smtp/test")
  @RequirePermission("ai:settings")
  public ResponseEntity<Map<String, Object>> testSmtpSettings(Authentication authentication) {
    // SMTP 연결 테스트 — 현재 설정으로 실제 연결 확인
    String host = "";
    // 실패 문구의 서버 응답 조각에서 지울 비밀번호(WD-676) — 비밀번호는 어떤 경우에도 토스트에 나가지 않는다.
    String password = null;
    // AUTH PLAIN 자격 증명 덩어리(Base64)를 지우는 데 쓸 사용자 이름(WD-686)
    String username = null;
    try {
      Map<String, String> config = settingsService.getSmtpConfig();
      host = config.getOrDefault("smtp.host", "");
      password = config.get("smtp.password");
      username = config.get("smtp.username");
      if (host.isBlank()) {
        return ResponseEntity.ok(
            Map.of("success", false, "message", "SMTP 가 설정되지 않았습니다. 호스트를 입력하고 저장한 뒤 다시 테스트하세요"));
      }

      // 리포트 메일과 같은 팩토리로 만든다(WD-627) — 포트·TLS(465 암시적 TLS, STARTTLS 강제/기회적)·타임아웃이 실제
      // 발송과 같아야 테스트 결과가 발송 결과를 말해 준다. 숫자가 아닌 옛 포트는 아래 catch 가 실패 응답으로 바꾼다.
      JavaMailSenderImpl sender = SmtpMailSenders.create(config);
      // 연결 실패는 호출 지점에서 가린 실패(분류 문구 포함)로 바꾼다(WD-693) — 아래 catch 의 describe 가 그 문구를 그대로 쓴다.
      SmtpFailureMessages.forCredentials(host, username, password)
          .callMasked(sender::testConnection);
      return ResponseEntity.ok(Map.of("success", true, "message", "SMTP 연결 성공"));
    } catch (Exception e) {
      // JavaMail 영어 원문 대신 고칠 방법을 담은 한국어 분류 문구(WD-676) — 리포트 메일 발송 실패 사유와 같은 문장이다.
      return ResponseEntity.ok(
          Map.of(
              "success",
              false,
              "message",
              SmtpFailureMessages.forCredentials(host, username, password).describe(e)));
    }
  }
}
