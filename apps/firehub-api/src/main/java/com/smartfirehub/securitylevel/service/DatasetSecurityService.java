package com.smartfirehub.securitylevel.service;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetAccessPolicy;
import com.smartfirehub.securitylevel.access.DatasetAction;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.dto.AccessGrantResponse;
import com.smartfirehub.securitylevel.dto.AddAccessGrantRequest;
import com.smartfirehub.securitylevel.dto.ChangeDatasetLevelRequest;
import com.smartfirehub.securitylevel.dto.GrantCandidatesResponse;
import com.smartfirehub.securitylevel.dto.SubjectClearance;
import com.smartfirehub.securitylevel.event.DatasetSecurityLevelChangedEvent;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository;
import com.smartfirehub.securitylevel.repository.DatasetAccessGrantRepository.GrantSubject;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.securitylevel.repository.SecurityLevelRepository;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 데이터셋 단위 보안 작업 — 등급 변경·허용 목록·상속·(S2) 파이프라인 출력 상향. 판정(볼 수 있는가)은 하지 않는다 — 호출 경로의 인터셉터·가드가 이미 했다. */
@Service
@RequiredArgsConstructor
public class DatasetSecurityService {

  private final DatasetAccessGrantRepository grantRepository;
  private final SecurityAuditRecorder audit;
  private final SecurityLevelRepository levelRepository;
  private final DatasetAccessGuard guard;

  /** 허용 목록 열람자 판정(WD-1410) — 항목 제거가 열람자를 0명으로 만드는지 본다. */
  private final DatasetViewerService viewerService;

  /** 허용 목록 대상의 유효 열람 등급 계산용(WD-292) — 판정 경로(ClearanceResolver)와 같은 조인을 쓴다. */
  private final DatasetAccessRepository accessRepository;

  /** 등급 변경 도메인 이벤트 발행기 — 후속 처리(PYTHON 슬롯 GRANT 동기화·외부 벡터 정리)를 이 서비스와 떼어 놓는다(공통 결정 R2: 발행은 B 소유). */
  private final ApplicationEventPublisher events;

  // 등급 변경의 편집 충돌 비교용 데이터셋 행 잠금(WD-2062).
  private final DatasetRepository datasetRepository;

  /**
   * clone 은 원본 등급을 상속하고 허용 목록을 복사한다(스펙 §4.2 2행, §4.5). 복사하지 않으면 허용 목록 필요 등급의 사본은 아무도 못 보는 고아가 된다.
   * 복제자는 원본을 볼 수 있었으므로 이미 목록에 있거나 역할로 충족한다.
   */
  @Transactional
  public void inheritFromSource(long sourceDatasetId, long newDatasetId, long actorUserId) {
    Long sourceLevel = levelRepository.findDatasetLevelId(sourceDatasetId);
    // 이벤트의 변경 전 등급 — 새 데이터셋은 생성 시 테넌트 기본 등급을 받았으므로 그 값을 읽어 둔다.
    Long before = levelRepository.findDatasetLevelId(newDatasetId);
    levelRepository.setDatasetLevel(newDatasetId, sourceLevel);
    int copied = grantRepository.copy(sourceDatasetId, newDatasetId, actorUserId);
    audit.record(
        actorUserId,
        "DATASET_SECURITY_LEVEL_CHANGE",
        "dataset",
        String.valueOf(newDatasetId),
        "복제 원본 등급 상속",
        Map.of(
            "sourceDatasetId", sourceDatasetId, "toLevelId", sourceLevel, "copiedGrants", copied));
    publishLevelChanged(
        newDatasetId, before, sourceLevel, DatasetSecurityLevelChangedEvent.Cause.CLONE_INHERIT);
  }

  /**
   * 파이프라인 출력의 자동 상향(판단 사항 5, 스펙 §4.5): 입력 최대 등급으로 올리고 자동 상향 시각을 남긴다. 결과 등급이 허용 목록 필요면 호출자(게이트)가 바로
   * 이어 {@link #narrowPipelineOutputAllowlist} 로 {실행 주체}를 포함한 시드로 좁힌다 — 비우면 다음 스텝부터 못 보는 고아가
   * 된다(WD-30).
   *
   * <p>상향 여부(입력보다 낮은가)는 호출자(PipelineSecurityGate)가 판단한다 — 여기서는 지정 등급으로 옮기기만 한다.
   */
  @Transactional
  public void raiseForPipelineOutput(long datasetId, LevelPolicy toLevel, long runAsUserId) {
    setPipelineOutputLevel(
        datasetId,
        toLevel,
        runAsUserId,
        true,
        "DATASET_SECURITY_LEVEL_AUTO_RAISE",
        "파이프라인 입력 등급에 따른 자동 상향");
  }

  /**
   * 러너가 이번 실행에서 새로 만든(빈) TEMP 출력의 등급을 입력 최대 등급으로 정확히 맞춘다(스펙 §4.5 — 기본 등급보다 낮아도). 상향이 아니므로 자동 상향 시각은
   * 남기지 않고 등급 변경 감사만 남긴다. 빈 테이블이라 낮춰도 노출되는 데이터가 없다 — 재사용 TEMP 에는 호출하지 않는다(호출자 책임). 다시 만든 TEMP 는 같은
   * id 라, 낮아지면 앞선 스텝 실행 기록이 superseded 가 된다({@link #setPipelineOutputLevel}).
   */
  @Transactional
  public void assignNewPipelineTempLevel(long datasetId, LevelPolicy level, long runAsUserId) {
    setPipelineOutputLevel(
        datasetId,
        level,
        runAsUserId,
        false,
        "DATASET_SECURITY_LEVEL_CHANGE",
        "파이프라인 신규 임시 출력 등급 = 입력 최대 등급");
  }

  /** 데이터셋의 자동 상향 시각 — 러너 TEMP 재생성 전 보관용(WD-302). 상향된 적이 없으면 null. */
  @Transactional(readOnly = true)
  public LocalDateTime currentAutoRaisedAt(long datasetId) {
    return levelRepository.findAutoRaisedAt(datasetId);
  }

  /**
   * 러너가 TEMP 를 같은 id 로 재생성할 때 이전 실행의 자동 상향 표시를 지운다(WD-302). 재생성한 TEMP 는 「새로 만든 빈 TEMP」라 등급을 이번 입력으로
   * 다시 정하는데({@link #assignNewPipelineTempLevel} — 낮추기 포함, 같으면 그대로), 옛 시각이 남으면 보안 탭이 낮아지거나 그대로인 등급을
   * 「자동 상향되었습니다」로 안내한다. 수동 변경({@link #changeLevel})이 지우는 것과 같은 취지다.
   */
  @Transactional
  public void clearAutoRaisedMarker(long datasetId) {
    levelRepository.clearAutoRaisedAt(datasetId);
  }

  /**
   * 실패한 러너 TEMP 재생성을 되돌릴 때 재생성 전 자동 상향 시각을 되살린다(WD-302) — 이전 등급·행이 돌아오므로 그 등급이 자동 상향이었다는 안내도 함께
   * 돌아와야 한다. 이번 실행 중에 게이트가 다시 상향해 시각이 찍혔으면 그 값을 둔다(더 최근 사실).
   */
  @Transactional
  public void restoreAutoRaisedMarker(long datasetId, LocalDateTime previousAutoRaisedAt) {
    if (previousAutoRaisedAt == null) {
      return;
    }
    levelRepository.restoreAutoRaisedAtIfAbsent(datasetId, previousAutoRaisedAt);
  }

  /** 데이터셋의 현재 보안 등급 id — 러너 TEMP 재생성 전 보관용(WD-238). */
  @Transactional(readOnly = true)
  public Long currentLevelId(long datasetId) {
    return levelRepository.findDatasetLevelId(datasetId);
  }

  /**
   * 실패한 러너 TEMP 재생성을 되돌릴 때 등급을 재생성 전 등급 이상으로 되돌린다(WD-238). 재생성한 TEMP 는 「새로 만든 빈 TEMP」로 취급돼 입력 등급으로
   * 정확히 맞춰지는데(낮추기 포함, {@link #assignNewPipelineTempLevel}), 실행이 실패해 이전 행을 되살리면 그 행이 낮아진 등급으로 노출된다.
   * 그래서 지금 등급이 이전 등급보다 낮을 때만 이전 등급으로 올린다 — 같거나 높으면(실행 중 상향) 그대로 둔다. 허용 목록은 쓰기 전 좁히기만 일어났으므로 건드리지
   * 않는다.
   *
   * @param previousLevelId 재생성 전 등급 id(null 이면 아무것도 하지 않는다)
   */
  @Transactional
  public void restoreRebuiltPipelineTempLevel(
      long datasetId, Long previousLevelId, long runAsUserId) {
    if (previousLevelId == null) {
      return;
    }
    Long currentId = levelRepository.findDatasetLevelId(datasetId);
    if (previousLevelId.equals(currentId)) {
      return;
    }
    // 이전 등급 정의가 그 사이 지워졌으면(등급 삭제는 데이터셋을 다른 등급으로 옮긴다) 되돌릴 대상이 없다 — 지금 등급을 둔다.
    LevelPolicy previous = levelRepository.findById(previousLevelId).orElse(null);
    if (previous == null) {
      return;
    }
    int currentRank =
        currentId == null
            ? Integer.MIN_VALUE
            : levelRepository.findById(currentId).map(LevelPolicy::rank).orElse(Integer.MIN_VALUE);
    if (currentRank >= previous.rank()) {
      return;
    }
    setPipelineOutputLevel(
        datasetId,
        previous,
        runAsUserId,
        false,
        "DATASET_SECURITY_LEVEL_CHANGE",
        "파이프라인 임시 출력 재생성 실패 — 되살린 이전 결과에 맞춰 이전 등급 복원");
  }

  /**
   * 파이프라인 출력 등급 변경 공통부 — 이전 등급을 읽고, 등급(자동 상향이면 상향 시각도)을 바꾸고, 감사를 남긴다. 허용 목록은 여기서 건드리지 않는다 — 게이트가
   * 좁히기({@link #narrowPipelineOutputAllowlist})·쓰기 후 확정({@link #resetPipelineOutputAllowlist})으로 따로
   * 처리한다(WD-30).
   *
   * <p>러너 TEMP 의 열람 범위가 넓어지면 앞선 스텝 실행 기록을 superseded 로 바꾼다(WD-2065) — 다시 채워진 TEMP 의 새 등급으로 옛 오류가
   * 드러나지 않게. 지금 스텝 실행은 등급을 정한 뒤 다시 기록하므로 예외가 없다. 사용자가 지정한 출력에는 표시하지 않는다.
   */
  private void setPipelineOutputLevel(
      long datasetId,
      LevelPolicy level,
      long runAsUserId,
      boolean autoRaise,
      String auditAction,
      String auditDescription) {
    Long fromId = levelRepository.findDatasetLevelId(datasetId);
    if (widens(fromId, level)) {
      supersedeTempRecords(datasetId, null);
    }
    levelRepository.setPipelineOutputLevel(datasetId, level.id(), autoRaise);
    audit.record(
        runAsUserId,
        auditAction,
        "dataset",
        String.valueOf(datasetId),
        auditDescription,
        Map.of("fromLevelId", fromId, "toLevelId", level.id()));
    publishLevelChanged(
        datasetId,
        fromId,
        level.id(),
        autoRaise
            ? DatasetSecurityLevelChangedEvent.Cause.AUTO_RAISE
            : DatasetSecurityLevelChangedEvent.Cause.PIPELINE_TEMP_ASSIGN);
  }

  /**
   * 등급을 바꾸면 새로 볼 수 있는 사람이나 AI 가 생기는가({@link DatasetAccessPolicy#widens}). 지금 등급을 모르면 넓어지는 것으로 본다.
   */
  private boolean widens(Long fromId, LevelPolicy to) {
    LevelPolicy from = fromId == null ? null : levelRepository.findById(fromId).orElse(null);
    return from == null || DatasetAccessPolicy.widens(from, to);
  }

  /**
   * 러너 TEMP 면 앞선 스텝 실행 기록을 superseded 로 바꾼다(WD-2065). 그 뒤로는 기록 등급으로만 판정하므로, 등급을 바꾸기 전에 지금 등급부터 기록에
   * 남긴다 — 실행 뒤에 올린 등급이 사라지지 않게.
   */
  private void supersedeTempRecords(long datasetId, Long exceptStepExecutionId) {
    if (levelRepository.isTempDataset(datasetId)) {
      keepLevelInStepRecords(datasetId);
      accessRepository.supersedeStepDatasets(datasetId, exceptStepExecutionId);
    }
  }

  /**
   * 데이터셋의 지금 등급을 스텝 실행 기록에 남긴다(WD-2065) — 기록 등급이 더 엄하면 그대로 둔다. TEMP 는 삭제 기록이 없어 지운 뒤에는 기록 등급으로만
   * 판정하므로, 지우는 트랜잭션 안에서 지우기 직전에도 부른다. 그대로 지우면 실행 뒤에 올린 등급이 사라져 옛 오류가 다시 보인다.
   */
  @Transactional
  public void keepLevelInStepRecords(long datasetId) {
    Long levelId = levelRepository.findDatasetLevelId(datasetId);
    LevelPolicy level = levelId == null ? null : levelRepository.findById(levelId).orElse(null);
    if (level == null) {
      return;
    }
    for (Long recordedId : accessRepository.findStepDatasetLevelIds(datasetId)) {
      if (recordedId.equals(levelId)) {
        continue;
      }
      LevelPolicy recorded = levelRepository.findById(recordedId).orElse(null);
      if (recorded != null && DatasetAccessPolicy.stricterForDeleted(level, recorded)) {
        accessRepository.replaceStepDatasetLevel(datasetId, recordedId, levelId);
      }
    }
  }

  /**
   * 파이프라인 출력 허용 목록 시드(스펙 §4.5, WD-30): 허용 목록 필요 입력들의 허용 항목 <b>교집합</b> ∪ {실행 주체}. 허용 목록 필요 입력이 없으면
   * {실행 주체}. 교집합은 "모든 허용 목록 입력에 올라 있던 대상"만 남기므로 열람자를 넓히지 않는다. 교집합은 항목 단위다(계획 결정 12 — 역할 항목과 사용자 항목을
   * 다른 대상으로 본다).
   */
  @Transactional(readOnly = true)
  public Set<GrantSubject> pipelineOutputSeed(Collection<Long> inputDatasetIds, long runAsUserId) {
    Set<Long> allowlisted = levelRepository.findAllowlistRequiredDatasetIds(inputDatasetIds);
    Map<Long, Set<GrantSubject>> subjects = grantRepository.findSubjects(allowlisted);
    Set<GrantSubject> seed = null;
    for (Long id : allowlisted) {
      Set<GrantSubject> s = subjects.getOrDefault(id, Set.of());
      if (seed == null) {
        seed = new HashSet<>(s);
      } else {
        seed.retainAll(s);
      }
    }
    Set<GrantSubject> result = seed == null ? new HashSet<>() : seed;
    result.add(GrantSubject.user(runAsUserId));
    return result;
  }

  /**
   * 출력 쓰기 <b>전</b> 허용 목록 좁히기(계획 결정 13): 기존 목록이 비었으면 시드, 아니면 기존 ∩ 시드 ∪ {실행 주체}. 출력 적재는 실행기 커넥션이라 이
   * 변경과 한 트랜잭션으로 묶을 수 없다 — 그래서 쓰기 전에는 새 열람자를 넣지 않는다(이전 실행 데이터가 남은 상태에서 넓히면 그 데이터가 새 사람에게 보인다). 실행
   * 주체는 이 스텝의 입력을 모두 볼 수 있음이 이미 판정됐으므로 언제나 넣는다(다음 스텝 {@code {{#N}}} 이 읽을 수 있고, 빈 목록 고아가 생기지 않게).
   *
   * <p>새 대상(실행 주체, 목록이 비었으면 시드 전체)이 들어올 수 있어 옛 기록 표시({@link #applyAllowlistDiff})가 여기서도 일어난다. 지금 스텝
   * 실행은 이 좁히기 뒤에 다시 기록하므로 예외가 없다(WD-2065).
   */
  @Transactional
  public void narrowPipelineOutputAllowlist(
      long datasetId, Set<GrantSubject> seed, long runAsUserId) {
    // 코드리뷰 CR1: 쓰기 후 확정(PipelineSecurityGate#completeOutputAllowlist)과 같은 데이터셋 행 잠금으로 직렬화한다 — 겹친
    // 실행의 확정이
    // 읽기→계산→쓰기 사이에 끼어 이 좁히기를 덮어쓰지(넓혀 두지) 못하게.
    lockDatasetRow(datasetId);
    Set<GrantSubject> current = currentSubjects(datasetId);
    Set<GrantSubject> target;
    if (current.isEmpty()) {
      target = new HashSet<>(seed);
    } else {
      target = new HashSet<>(current);
      target.retainAll(seed);
    }
    target.add(GrantSubject.user(runAsUserId));
    applyAllowlistDiff(datasetId, current, target, runAsUserId, null, "파이프라인 출력 허용 목록 좁히기(쓰기 전)");
  }

  /**
   * 러너 소유 TEMP 쓰기 <b>성공 뒤</b> 허용 목록을 시드로 정확히 맞춘다(WD-30 — 매 실행 재계산, 넓힘 포함). <b>전제(호출자 책임)</b>: 출력이
   * 이번 실행으로 전부 교체됐어야 한다(새 TEMP·REPLACE·전체 재구축) — 그래야 넓혀도 이전 실행 행이 새 사람에게 보이지 않는다. APPEND/MERGE 로 이전
   * 행이 남는 출력에는 부르지 않는다(게이트가 계획을 만들지 않음, 리뷰 I1). 사용자 지정 출력에도 부르지 않는다(사용자가 관리하는 목록).
   *
   * <p>쓰기가 끝난 뒤라 지금 스텝 실행은 이미 기록했으므로, 옛 기록 표시({@link #applyAllowlistDiff})에서 stepExecutionId 를
   * 뺀다(null 이면 빼지 않는다, WD-2065).
   */
  @Transactional
  public void resetPipelineOutputAllowlist(
      long datasetId, Set<GrantSubject> seed, long runAsUserId, Long stepExecutionId) {
    // 코드리뷰 CR1: 좁히기와 같은 행 잠금(호출자 게이트가 이미 잡았으면 같은 트랜잭션이라 재진입)
    lockDatasetRow(datasetId);
    Set<GrantSubject> target = new HashSet<>(seed);
    target.add(GrantSubject.user(runAsUserId));
    Set<GrantSubject> current = currentSubjects(datasetId);
    applyAllowlistDiff(
        datasetId, current, target, runAsUserId, stepExecutionId, "파이프라인 출력 허용 목록 재계산(쓰기 후)");
  }

  /**
   * 파이프라인 출력 허용 목록 변경(쓰기 전 좁히기·쓰기 후 확정)을 데이터셋 단위로 직렬화하는 행 잠금(코드리뷰 CR1). 호출 트랜잭션 끝까지 유지된다. 데이터셋이
   * 없으면(동시 실행이 TEMP 를 지우고 다시 만든 경우) 잠글 행이 없을 뿐 — 이후 허용 목록 조회·변경도 대상이 없다.
   *
   * @return 데이터셋 행이 있어 잠갔으면 true
   */
  @Transactional
  public boolean lockDatasetRow(long datasetId) {
    return levelRepository.lockDatasetRow(datasetId);
  }

  private Set<GrantSubject> currentSubjects(long datasetId) {
    return grantRepository.findSubjects(List.of(datasetId)).getOrDefault(datasetId, Set.of());
  }

  /**
   * 바뀐 항목만 반영·감사한다 — 같은 결과면 아무것도 하지 않아 실행마다 감사가 쌓이지 않는다. 추가 먼저, 삭제 나중(중간에 빈 목록이 되지 않게). 동시 실행이 먼저
   * 넣은 항목은 새로 넣지 않으므로 감사도 남기지 않는다.
   *
   * <p>러너 TEMP 의 목록에 없던 대상이 들어오면 앞선 스텝 실행 기록을 superseded 로 바꾼다(WD-2065) — 다시 채워진 TEMP 의 새 목록으로 옛
   * 오류가 드러나지 않게. 사용자가 지정한 출력에는 표시하지 않는다.
   *
   * @param exceptStepExecutionId 이미 지금 내용으로 기록해 표시하지 않을 스텝 실행. 없으면 null
   */
  private void applyAllowlistDiff(
      long datasetId,
      Set<GrantSubject> current,
      Set<GrantSubject> target,
      long actor,
      Long exceptStepExecutionId,
      String description) {
    if (!current.containsAll(target)) {
      supersedeTempRecords(datasetId, exceptStepExecutionId);
    }
    for (GrantSubject s : target) {
      if (current.contains(s)) {
        continue;
      }
      grantRepository
          .insertSubject(datasetId, s, actor)
          .ifPresent(
              id ->
                  audit.record(
                      actor,
                      "DATASET_ACCESS_GRANT_ADD",
                      "dataset",
                      String.valueOf(datasetId),
                      description,
                      Map.of("grantId", id, "type", s.type(), "subjectId", s.subjectId())));
    }
    for (GrantSubject s : current) {
      if (target.contains(s)) {
        continue;
      }
      if (grantRepository.deleteSubject(datasetId, s) > 0) {
        audit.record(
            actor,
            "DATASET_ACCESS_GRANT_REMOVE",
            "dataset",
            String.valueOf(datasetId),
            description,
            Map.of("type", s.type(), "subjectId", s.subjectId()));
      }
    }
  }

  /**
   * 등급 변경(스펙 §4.7): 본인 자격 초과 금지, 하향은 사유 필수, 허용 목록 필요 등급으로 갈 때 변경자가 볼 수 없게 되면 본인을 목록에 넣는다(판단 사항 11 —
   * 변경 직후 본인도 못 보는 잠김 방지).
   */
  @Transactional
  public void changeLevel(long datasetId, ChangeDatasetLevelRequest req, Clearance caller) {
    LevelPolicy to =
        levelRepository
            .findById(req.securityLevelId())
            .orElseThrow(
                () ->
                    new CodedApiException(
                        HttpStatus.BAD_REQUEST, "SECURITY_LEVEL_NOT_FOUND", "보안 등급을 찾을 수 없습니다."));
    if (to.rank() > caller.rank()) {
      throw new CodedApiException(
          HttpStatus.FORBIDDEN, "CLASSIFY_ABOVE_CLEARANCE", "본인 열람 등급보다 높은 등급으로 지정할 수 없습니다.");
    }
    // WD-2062: 데이터셋 행을 먼저 잠그고 현재 등급을 읽는다 — 잠금 없이 비교하면 동시에 들어온 두 변경이 같은 값을 읽어 둘 다 통과한다.
    // NO KEY UPDATE 인 이유: lockDatasetAndFindLevelId 의 FOR UPDATE 는 데이터 적재의 KEY SHARE 를 막는다.
    // 잠글 행이 없으면(그사이 삭제) 아래 등급 조회가 500 이 되므로 DatasetService 처럼 404 로 끝낸다.
    if (datasetRepository.lockUpdatedAtById(datasetId).isEmpty()) {
      throw new DatasetNotFoundException();
    }
    LevelPolicy from =
        levelRepository.findById(levelRepository.findDatasetLevelId(datasetId)).orElseThrow();
    // 화면이 본 등급이 낡았으면 하향 사유를 묻기 전에 거부한다. 볼 수 없는 등급일 수 있어 메시지에 등급 이름을 넣지 않는다.
    if (req.expectedSecurityLevelId() != null && !req.expectedSecurityLevelId().equals(from.id())) {
      throw new EditConflictException("그사이 이 데이터셋의 보안 등급이 바뀌었습니다. 지금 등급을 확인한 뒤 다시 변경하세요.");
    }
    String reason =
        SecurityLevelService.requireDowngradeReason(
            to.rank() < from.rank(), req.reason(), "등급을 낮추려면 사유(10자 이상)가 필요합니다.");
    // 수동 변경은 자동 상향 표시를 지운다 — 남기면 하향 뒤에도 "자동 상향되었습니다" 배너가 남는다(계획 결정 15).
    levelRepository.setDatasetLevelClearingAutoRaise(datasetId, to.id());
    // 허용 목록 필요 등급이면 (목록이 비었거나 본인이 못 보게 되는 경우) 본인을 시드한다(스펙 §2.4).
    // 관리자 우회(admin_bypass)로 보인다는 이유로 건너뛰면 목록이 빈 채로 남고, 우회를 끄는 순간 아무도 못 보는 고아가 된다.
    boolean seededSelf = false;
    if (to.allowlistRequired()
        && !grantRepository.existsUser(datasetId, caller.userId())
        && (grantRepository.countByDataset(datasetId) == 0
            || !guard.check(caller, datasetId, DatasetAction.VIEW, null).allowed())) {
      grantRepository.insertUser(datasetId, caller.userId(), caller.userId());
      seededSelf = true;
    }
    Map<String, Object> meta = new HashMap<>();
    meta.put("fromLevelId", from.id());
    meta.put("fromLevelName", from.name());
    meta.put("toLevelId", to.id());
    meta.put("toLevelName", to.name());
    meta.put("reason", reason.isEmpty() ? null : reason);
    meta.put("seededSelf", seededSelf);
    audit.record(
        caller.userId(),
        "DATASET_SECURITY_LEVEL_CHANGE",
        "dataset",
        String.valueOf(datasetId),
        from.name() + " → " + to.name(),
        meta);
    // 같은 등급으로의 변경도 UPDATE·감사를 그대로 하므로 이벤트도 낸다 — 구독자의 재동기화는 멱등이다.
    publishLevelChanged(
        datasetId, from.id(), to.id(), DatasetSecurityLevelChangedEvent.Cause.MANUAL);
  }

  /**
   * 데이터셋 등급 변경 이벤트를 낸다. 반드시 {@code @Transactional} 메서드 안에서 불러야 한다 — 트랜잭션 없이 내면 구독자가 받지 못한다. 리스너가 다른
   * 스레드에서 돌 수 있어 tenantId 를 지금 컨텍스트에서 실어 보낸다.
   *
   * <p><b>구독자 계약(WD-624).</b> PYTHON 읽기 권한 구독자({@code PythonReadGrantListener})는 <b>커밋
   * 직전(BEFORE_COMMIT)</b>에도 돈다 — 이 트랜잭션 안에서 테넌트 동기화 잠금을 짧게(최대 몇 초) 기다리고 그 테이블의 남는 권한을 회수하므로 <b>커밋
   * 지연이 늘 수 있다</b>. 그 구독자는 이 트랜잭션을 <b>절대 롤백시키지 않는다</b>(savepoint 안에서 돌고 실패하면 막기 쪽 대체 경로로 간다) — 이
   * 메서드를 부르는 업무(클론·파이프라인 실패 복원·관리자 변경)는 구독자 때문에 실패하지 않는다. 롤백되면 커밋 뒤 작업(재동기화)은 돌지 않는다.
   */
  private void publishLevelChanged(
      long datasetId, Long fromId, long toId, DatasetSecurityLevelChangedEvent.Cause cause) {
    events.publishEvent(
        new DatasetSecurityLevelChangedEvent(
            TenantContext.require("등급 변경 이벤트"), datasetId, fromId, toId, cause));
  }

  /** 허용 목록 조회(카드 표시용). 항목마다 대상 열람 등급과 효과 여부를 싣는다(WD-292). */
  @Transactional(readOnly = true)
  public List<AccessGrantResponse> listGrants(long datasetId) {
    var rows = grantRepository.findByDataset(datasetId);
    var ctx = subjectClearanceContext(datasetId, rows);
    return rows.stream().map(g -> toResponse(g, ctx)).toList();
  }

  /** 항목 1개 응답 — 추가 응답도 목록과 같은 필드를 갖게 한다(WD-292). */
  private AccessGrantResponse toResponse(DatasetAccessGrantRepository.GrantRow g) {
    return toResponse(g, subjectClearanceContext(g.datasetId(), List.of(g)));
  }

  private static AccessGrantResponse toResponse(
      DatasetAccessGrantRepository.GrantRow g, SubjectClearanceContext ctx) {
    SubjectClearance c = g.userId() != null ? ctx.forUser(g.userId()) : ctx.forRole(g.roleId());
    return new AccessGrantResponse(
        g.id(),
        g.type(),
        g.subjectId(),
        g.subjectName(),
        g.grantedByName(),
        g.grantedAt(),
        c,
        ctx.sufficient(c));
  }

  /**
   * 허용 목록 대상의 열람 등급 판단 재료(WD-292) — 데이터셋 등급, 등급 정의(rank → 등급), 사용자 유효 rank, 역할 등급.
   *
   * <p>효과 판단은 열람 판정({@link com.smartfirehub.securitylevel.access.DatasetAccessPolicy#decide})의 첫
   * 절(rank 비교)과 같다: 대상 rank ≥ 데이터셋 등급 rank. admin_bypass 는 허용 목록만 건너뛰고 rank 는 건너뛰지 않으므로 여기서 보지 않는다.
   * 판정 자체는 바꾸지 않는다 — 표시용이다.
   */
  private record SubjectClearanceContext(
      LevelPolicy datasetLevel,
      Map<Integer, LevelPolicy> levelByRank,
      Map<Long, LevelPolicy> levelById,
      Map<Long, Integer> userRanks,
      Map<Long, Long> roleLevelIds) {

    /** 사용자 유효 열람 등급 — 역할이 없으면(NO_RANK) null. */
    SubjectClearance forUser(long userId) {
      Integer rank = userRanks.get(userId);
      if (rank == null) {
        return null;
      }
      LevelPolicy l = levelByRank.get(rank);
      // rank 는 테넌트 안에서 유일하다(uq_security_level_rank) — 이름을 못 찾을 일은 없지만 rank 만은 보존한다.
      return l != null ? SubjectClearance.of(l) : new SubjectClearance(null, null, rank);
    }

    /** 역할 열람 등급(max_security_level). 역할이 없으면 null. */
    SubjectClearance forRole(long roleId) {
      Long levelId = roleLevelIds.get(roleId);
      LevelPolicy l = levelId == null ? null : levelById.get(levelId);
      return l == null ? null : SubjectClearance.of(l);
    }

    /** 대상 등급이 데이터셋 등급 이상인가. 등급을 모르면(대상 무자격·데이터셋 등급 불명) false — 판정과 같은 fail-closed. */
    boolean sufficient(SubjectClearance c) {
      return c != null && datasetLevel != null && c.rank() >= datasetLevel.rank();
    }
  }

  /** 주어진 허용 항목들의 대상 등급 판단 재료를 한 번에 읽는다(사용자·역할 각각 일괄 조회). */
  private SubjectClearanceContext subjectClearanceContext(
      long datasetId, Collection<DatasetAccessGrantRepository.GrantRow> rows) {
    Set<Long> userIds = new HashSet<>();
    Set<Long> roleIds = new HashSet<>();
    for (var g : rows) {
      if (g.userId() != null) {
        userIds.add(g.userId());
      } else if (g.roleId() != null) {
        roleIds.add(g.roleId());
      }
    }
    return subjectClearanceContext(datasetId, userIds, roleLevelIds(roleIds));
  }

  private SubjectClearanceContext subjectClearanceContext(
      long datasetId, Collection<Long> userIds, Map<Long, Long> roleLevelIds) {
    long tenantId = TenantContext.require("허용 목록 대상 열람 등급");
    List<LevelPolicy> levels = levelRepository.findAll();
    Map<Integer, LevelPolicy> byRank = new HashMap<>();
    Map<Long, LevelPolicy> byId = new HashMap<>();
    levels.forEach(
        l -> {
          byRank.put(l.rank(), l);
          byId.put(l.id(), l);
        });
    Long datasetLevelId = levelRepository.findDatasetLevelId(datasetId);
    LevelPolicy datasetLevel = datasetLevelId == null ? null : byId.get(datasetLevelId);
    return new SubjectClearanceContext(
        datasetLevel,
        byRank,
        byId,
        accessRepository.findMaxRanksByUser(userIds, tenantId),
        roleLevelIds);
  }

  /** 역할 id → 역할 열람 등급 id(max_security_level_id). 이 테넌트(RLS) 역할만 나온다. */
  private Map<Long, Long> roleLevelIds(Collection<Long> roleIds) {
    if (roleIds.isEmpty()) {
      return Map.of();
    }
    return levelRepository.findRoleLevelIds(roleIds);
  }

  /**
   * 허용 항목 추가. dataset_access_grant 의 user/role FK 는 테넌트 복합 FK 가 아니라서 DB 가 타 테넌트 대상을 막지 못한다 — 그래서
   * 사용자는 이 테넌트 ACTIVE 멤버, 역할은 이 테넌트(RLS) 역할인지 여기서 검증한다. 이미 있는 항목이면 새로 만들지 않고 기존 항목을 돌려준다(멱등, 감사
   * 없음).
   */
  @Transactional
  public AccessGrantResponse addGrant(long datasetId, AddAccessGrantRequest req, long actor) {
    boolean user = req.userId() != null;
    boolean role = req.roleId() != null;
    if (user == role) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST, "GRANT_SUBJECT_INVALID", "사용자 또는 역할 중 하나를 지정하세요.");
    }
    long tenantId = TenantContext.require("허용 목록 추가");
    if (user && !levelRepository.isActiveMember(req.userId(), tenantId)) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST, "GRANT_SUBJECT_INVALID", "이 워크스페이스의 활성 멤버가 아닙니다.");
    }
    if (role && !levelRepository.roleExists(req.roleId())) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST, "GRANT_SUBJECT_INVALID", "역할을 찾을 수 없습니다.");
    }
    long subjectId = user ? req.userId() : req.roleId();
    String type = user ? "USER" : "ROLE";
    var existing = grantRepository.findByDatasetAndSubject(datasetId, req.userId(), req.roleId());
    if (existing.isPresent()) {
      return toResponse(existing.get());
    }
    // 후속 F5: 위 조회와 INSERT 사이에 같은 대상이 동시에 추가되면 INSERT 가 유니크 위반(DuplicateKeyException → 코드 없는 일반 409,
    // 순차 중복과 다른 계약)으로 끝났다. 충돌을 문장 안에서
    // 흡수하고(ON CONFLICT DO NOTHING), 넣지 못했으면 먼저 커밋된 승자의 항목을 순차 중복 추가와 같은 계약(기존 항목 반환, 감사 없음)으로 돌려준다.
    var inserted = grantRepository.insertIfAbsent(datasetId, req.userId(), req.roleId(), actor);
    if (inserted.isEmpty()) {
      return toResponse(
          grantRepository
              .findByDatasetAndSubject(datasetId, req.userId(), req.roleId())
              .orElseThrow());
    }
    long id = inserted.get();
    audit.record(
        actor,
        "DATASET_ACCESS_GRANT_ADD",
        "dataset",
        String.valueOf(datasetId),
        null,
        Map.of("grantId", id, "type", type, "subjectId", subjectId));
    return toResponse(grantRepository.findRowById(id).orElseThrow());
  }

  /**
   * 마지막 항목은 허용 목록 필요 등급에서 제거 불가(스펙 §2.4) — 아무도 못 보는 고아 방지.
   *
   * <p>WD-1408 — 항목 수만 보면 "열람 자격이 충분한 항목이 0개"가 되는 삭제를 못 막는다. 남는 항목이 모두 자격 미달(대상 rank &lt; 데이터셋 등급
   * rank)이면 {@code DatasetAccessInterceptor} 가 모든 {@code /datasets/{id}/**} 앞에서 VIEW 를 강제하므로 관리자 포함
   * 누구도 그 데이터셋을 보거나 허용 목록·등급을 고칠 수 없다(고아). 관리 작업과 열람 자격의 분리·등급 변경 경로의 같은 종류 고아 방지는 분류가 정한 범위 밖이다.
   *
   * <p>WD-1410 — 그 "자격 충분 항목" 수도 아직 충분하지 않다: 구성원이 0명인 역할 항목, 비활성 계정 항목, 항목 역할 등급은 낮지만 구성원이 다른 높은
   * 역할로 열람하는 경우를 항목 단위 rank 비교는 잘못 센다. 그래서 {@link DatasetViewerService#removalOrphans} 로 한 번 읽은
   * 스냅샷에서 「삭제 전에는 열람자가 있고(이미 고아면 정리 삭제는 막지 않는다) 이 항목이 없으면 0명」일 때 {@code
   * ALLOWLIST_LAST_SUFFICIENT_ENTRY} 로 거부한다 — 강제 경로가 쓰는 열람 규칙({@code DatasetAccessPolicy#canView})을
   * 후보 사용자마다 그대로 돌려 판정한다.
   *
   * <p>코드리뷰 CR4 — "개수 확인 → 삭제"는 READ COMMITTED 에서 경합한다: 항목이 2개일 때 두 요청이 동시에 서로 다른 항목을 지우면 둘 다 상대의
   * (미커밋) 삭제를 못 보고 개수 2 를 읽어 통과해 목록이 비었다. 그래서 먼저 데이터셋 행을 {@code FOR UPDATE} 로 잠가 같은 데이터셋의 제거를 직렬화한다
   * — 뒤 요청은 앞 요청 커밋 후에 개수를 읽어 거부된다. 등급 변경({@link #changeLevel})도 같은 행을 UPDATE 하므로 이 잠금과 직렬화된다(등급을
   * 허용 목록 등급으로 올리는 중의 제거도 새 등급으로 판단).
   */
  @Transactional
  public void removeGrant(long datasetId, long grantId, long actor) {
    Long levelId =
        levelRepository
            .lockDatasetAndFindLevelId(datasetId)
            // 데이터셋이 없으면 그 항목도 없다 — 잠금을 앞으로 옮기기 전과 같은 404 로 답한다.
            .orElseThrow(this::grantNotFound);
    var grant =
        grantRepository
            .findById(grantId)
            .filter(g -> g.datasetId() == datasetId)
            .orElseThrow(this::grantNotFound);
    boolean allowlistLevel =
        levelRepository.findById(levelId).map(LevelPolicy::allowlistRequired).orElse(false);
    if (allowlistLevel && grantRepository.countByDataset(datasetId) <= 1) {
      throw new CodedApiException(
          HttpStatus.CONFLICT, "ALLOWLIST_LAST_ENTRY", "마지막 허용 목록 항목은 제거할 수 없습니다.");
    }
    // WD-1410: 위 FOR UPDATE 잠금 뒤의 새 읽기로 판정하므로 동시 제거와 직렬화된 최신 상태를 본다. 이미 열람자가 없는(고아) 데이터셋의
    // 정리 삭제는 이번 삭제 탓이 아니라 막지 않는다 — 삭제 전엔 열람자가 있고 삭제 후엔 없을 때만 거부한다. 두 판정은 한 번 읽은 스냅샷으로 한다.
    if (allowlistLevel && viewerService.removalOrphans(datasetId, grantId)) {
      throw new CodedApiException(
          HttpStatus.CONFLICT,
          "ALLOWLIST_LAST_SUFFICIENT_ENTRY",
          "열람 자격이 충분한 마지막 허용 목록 항목은 제거할 수 없습니다. 먼저 자격이 충분한 다른 대상을 추가해 주세요.");
    }
    grantRepository.delete(grantId);
    audit.record(
        actor,
        "DATASET_ACCESS_GRANT_REMOVE",
        "dataset",
        String.valueOf(datasetId),
        null,
        Map.of("grantId", grantId, "type", grant.type(), "subjectId", grant.subjectId()));
  }

  /**
   * 추가 후보 — 이 테넌트 ACTIVE 멤버와 역할. membership 은 RLS 없는 전역 테이블이라 tenant_id 를 명시한다.
   *
   * <p>WD-292: 후보마다 열람 등급(사용자는 유효 등급, 역할은 역할 등급)과 이 데이터셋 등급 충족 여부를 싣는다. 등급이 모자란 대상도 빼지 않는다 — 등급을
   * 올리기 전에 미리 등록해 두는 것도 정당한 사용이라, 웹이 경고만 한다.
   */
  @Transactional(readOnly = true)
  public GrantCandidatesResponse candidates(long datasetId) {
    long tenantId = TenantContext.require("허용 목록 후보");
    var users = levelRepository.findCandidateUsers(tenantId);
    var roles = levelRepository.findCandidateRoles();
    Map<Long, Long> roleLevelIds = new HashMap<>();
    roles.forEach(r -> roleLevelIds.put(r.id(), r.levelId()));
    var ctx =
        subjectClearanceContext(
            datasetId,
            users.stream().map(SecurityLevelRepository.CandidateUser::id).toList(),
            roleLevelIds);
    return new GrantCandidatesResponse(
        users.stream()
            .map(
                u -> {
                  SubjectClearance c = ctx.forUser(u.id());
                  return new GrantCandidatesResponse.UserCandidate(
                      u.id(), u.name(), u.email(), c, ctx.sufficient(c));
                })
            .toList(),
        roles.stream()
            .map(
                r -> {
                  SubjectClearance c = ctx.forRole(r.id());
                  return new GrantCandidatesResponse.RoleCandidate(
                      r.id(), r.name(), c, ctx.sufficient(c));
                })
            .toList());
  }

  private CodedApiException grantNotFound() {
    return new CodedApiException(HttpStatus.NOT_FOUND, "GRANT_NOT_FOUND", "허용 항목을 찾을 수 없습니다.");
  }
}
