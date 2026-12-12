package com.smartfirehub.proactive.service;

import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.naming.ResourceKind;
import com.smartfirehub.global.naming.ResourceNameGuard;
import com.smartfirehub.proactive.dto.CreateReportTemplateRequest;
import com.smartfirehub.proactive.dto.ReportTemplateResponse;
import com.smartfirehub.proactive.dto.ReportTemplateSummaryResponse;
import com.smartfirehub.proactive.dto.UpdateReportTemplateRequest;
import com.smartfirehub.proactive.exception.ProactiveJobException;
import com.smartfirehub.proactive.exception.ProactiveJobNotFoundException;
import com.smartfirehub.proactive.repository.ReportTemplateRepository;
import com.smartfirehub.proactive.util.ReportTemplateSectionValidator;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
public class ReportTemplateService {

  /**
   * 리포트 양식을 찾을 수 없을 때(404·400 공통) 사용자에게 보이는 안내(WD-1496). 내부 용어(템플릿)·원시 ID 를 노출하지 않으려고 한 곳에서 정의해 모든
   * 던지는 곳이 같은 문구를 쓴다.
   */
  public static final String TEMPLATE_NOT_FOUND_MESSAGE = "리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.";

  private final ReportTemplateRepository reportTemplateRepository;

  /** 작성자 본인의 생성·수정·삭제 감사(WD-464). */
  private final ProactiveAuditRecorder auditRecorder;

  // 같은 소유자(+기본 양식) 안 이름 중복 방지(WD-824)
  private final ResourceNameGuard nameGuard;

  /**
   * 수정 감사의 바뀐 항목 키 → 설명용 라벨(WD-464). 섹션은 무엇이 바뀌었든(추가·삭제·순서·내용) "sections" 하나로만 남긴다 — 섹션 내용·스타일 값은
   * 감사에 싣지 않는다.
   */
  private static final Map<String, String> AUDIT_FIELD_LABELS =
      Map.of("name", "이름", "description", "설명", "sections", "섹션", "style", "스타일");

  /**
   * 리포트 양식 목록을 요약 정보(섹션 전체 JSONB 제외)로 page/size 페이지네이션 조회한다(#632). AI
   * subagent(list_report_templates)와 프론트엔드 목록 탭이 공통으로 사용하며, 상세 구조는 {@link #getTemplate(Long,
   * Long)}로 별도 조회해야 한다.
   */
  @Transactional(readOnly = true)
  public List<ReportTemplateSummaryResponse> getTemplates(Long userId, int page, int size) {
    return reportTemplateRepository.findAllForUser(userId, page, size);
  }

  /** 리포트 양식 단건 조회 — 기본 양식과 본인 양식만 보인다. 남의 양식은 없는 양식과 같은 404 로 답한다(WD-163, 존재 여부도 드러내지 않음). */
  @Transactional(readOnly = true)
  public ReportTemplateResponse getTemplate(Long id, Long userId) {
    return reportTemplateRepository
        .findVisibleTo(id, userId)
        .orElseThrow(() -> new ProactiveJobNotFoundException(TEMPLATE_NOT_FOUND_MESSAGE));
  }

  @Transactional
  public ReportTemplateResponse createTemplate(CreateReportTemplateRequest request, Long userId) {
    // 섹션 검증(WD-298) — 화면 밖(API·AI 도구)에서 들어온 깨진 섹션을 저장 전에 400 으로 거절한다.
    ReportTemplateSectionValidator.validate(request.sections());
    // 내가 쓸 수 있는 양식(본인 + 기본 양식)에 같은 이름이 있으면 409(WD-824) — 잠금 아래에서 검사해 동시 생성 둘이 모두 통과하지 못한다.
    nameGuard.requireUnused(
        ResourceKind.REPORT_TEMPLATE,
        userId,
        request.name(),
        () -> reportTemplateRepository.existsByOwnerAndName(userId, request.name(), null));
    Long id =
        reportTemplateRepository.create(
            request.name(), request.description(), request.sections(), request.style(), userId);
    ReportTemplateResponse created =
        reportTemplateRepository
            .findById(id)
            .orElseThrow(() -> new ProactiveJobException("리포트 양식 생성에 실패했습니다."));
    // 감사(WD-464) — 저장이 끝난 뒤 같은 트랜잭션에서 남긴다. 이름만 싣고 섹션 내용은 싣지 않는다.
    auditRecorder.created(
        userId,
        ProactiveAuditRecorder.RESOURCE_TEMPLATE,
        ProactiveAuditRecorder.LABEL_TEMPLATE,
        id,
        created.name(),
        null);
    return created;
  }

  /** 편집 충돌 안내 문구(WD-364) — 웹은 코드로 충돌 창을 띄우고, 코드를 모르는 호출부(AI 도구 등)는 이 문구를 그대로 보인다. */
  static final String EDIT_CONFLICT_MESSAGE = "이 리포트 양식은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /**
   * 양식을 고친다 — 섹션은 전체 교체다.
   *
   * @return 새로 저장된 수정 시각 — 웹이 다음 저장의 기준 버전으로 쓴다(WD-364). 돌려주지 않으면 저장 직후 재조회가 오기 전에 다시 고쳐 저장할 때 자기
   *     저장과 충돌한다.
   */
  @Transactional
  public LocalDateTime updateTemplate(Long id, UpdateReportTemplateRequest request, Long userId) {
    ReportTemplateResponse template = getTemplate(id, userId);
    if (template.builtin()) {
      throw new ProactiveJobException("기본 리포트 양식은 수정할 수 없습니다");
    }
    // 섹션 검증(WD-298) — 섹션을 바꾸는 요청만 검사한다(null 이면 기존 섹션 유지). 소유자·빌트인 확인 뒤라 남의 양식 존재를 드러내지 않는다.
    ReportTemplateSectionValidator.validate(request.sections());
    // 낙관적 잠금(WD-364) — 소유자(404)·빌트인 확인 뒤에 한다: 먼저 하면 남의 양식에 대한 낡은 요청이 409 를 받아 존재가 드러난다.
    // 행 잠금을 잡고 수정 시각을 읽어 편집 기준 버전과 비교한다 — 잠금은 트랜잭션 끝까지 유지되어 동시 저장 둘이 같은 버전으로 통과하지 못한다.
    LocalDateTime currentUpdatedAt =
        reportTemplateRepository
            .lockUpdatedAtById(id)
            .orElseThrow(() -> new ProactiveJobNotFoundException(TEMPLATE_NOT_FOUND_MESSAGE))
            .updatedAt();
    EditConflictException.check(
        request.expectedUpdatedAt(), currentUpdatedAt, EDIT_CONFLICT_MESSAGE);
    // 감사 비교용 저장 전 값(WD-464) — 행 잠금 뒤에 다시 읽어, 기준 버전 없이 들어온 저장(AI 도구)도 동시 저장의 값이 섞이지 않게 한다.
    ReportTemplateResponse before = reportTemplateRepository.findById(id).orElse(template);
    // 이름이 바뀐 저장만 중복을 검사한다(WD-824) — 판정 기준·이유는 ResourceNameGuard.requireUnusedOnRename 참고. 기준값은 행 잠금
    // 뒤에 읽은 값이다.
    nameGuard.requireUnusedOnRename(
        ResourceKind.REPORT_TEMPLATE,
        userId,
        before.name(),
        request.name(),
        // 개명 판정은 저장소 SQL 이 실제로 쓰는 비교 기준을 따른다(WD-1094) — PG 는 유니코드 공백까지, Tibero 는 ASCII 만.
        reportTemplateRepository.nameComparison(),
        () -> reportTemplateRepository.existsByOwnerAndName(userId, request.name(), id));
    LocalDateTime savedUpdatedAt =
        reportTemplateRepository.update(
            id, userId, request.name(), request.description(), request.sections(), request.style());
    // 감사(WD-464) — 저장 전 값과 저장 후 다시 읽은 값을 비교한다.
    reportTemplateRepository.findById(id).ifPresent(after -> auditUpdate(userId, before, after));
    return savedUpdatedAt;
  }

  /**
   * 양식 수정 감사(WD-464). 저장 전후 DB 값을 비교해 바뀐 항목 이름만 모은다 — 바뀐 항목이 없으면 남기지 않는다. 섹션은 DB 에서 다시 읽은 JSON 끼리
   * 비교한다(요청 값과 비교하면 숫자 타입 차이로 오탐한다).
   */
  private void auditUpdate(
      Long userId, ReportTemplateResponse before, ReportTemplateResponse after) {
    List<String> changed = new ArrayList<>();
    if (!Objects.equals(before.name(), after.name())) changed.add("name");
    if (!Objects.equals(before.description(), after.description())) changed.add("description");
    if (!Objects.equals(before.sections(), after.sections())) changed.add("sections");
    if (!Objects.equals(before.style(), after.style())) changed.add("style");
    auditRecorder.updated(
        userId,
        ProactiveAuditRecorder.RESOURCE_TEMPLATE,
        ProactiveAuditRecorder.LABEL_TEMPLATE,
        after.id(),
        after.name(),
        changed,
        AUDIT_FIELD_LABELS);
  }

  @Transactional
  public void deleteTemplate(Long id, Long userId) {
    ReportTemplateResponse template = getTemplate(id, userId);
    if (template.builtin()) {
      throw new ProactiveJobException("기본 리포트 양식은 삭제할 수 없습니다");
    }
    // 동시 삭제(WD-584) — 위 조회는 먼저 지운 쪽이 커밋하기 전이면 통과한다. 진 쪽 DELETE 는 그 커밋을 기다린 뒤 0 행이므로, 순차 두 번째
    // 삭제(getTemplate)와 같은 404·문구로 끝내고 감사를 남기지 않는다.
    if (reportTemplateRepository.delete(id, userId) == 0) {
      throw new ProactiveJobNotFoundException(TEMPLATE_NOT_FOUND_MESSAGE);
    }
    // 감사(WD-464) — 이름은 지우기 전에 읽은 값(위 getTemplate)을 쓴다. 실제로 지운 요청만 남긴다(WD-584).
    auditRecorder.deleted(
        userId,
        ProactiveAuditRecorder.RESOURCE_TEMPLATE,
        ProactiveAuditRecorder.LABEL_TEMPLATE,
        id,
        template.name());
  }
}
