package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.dto.PipelineStepResponse;
import com.smartfirehub.pipeline.exception.CyclicDependencyException;
import com.smartfirehub.pipeline.exception.PipelineHasNoStepsException;
import com.smartfirehub.pipeline.exception.PipelineInactiveException;
import com.smartfirehub.pipeline.exception.PipelineNotFoundException;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import com.smartfirehub.pipeline.repository.PipelineRepository;
import com.smartfirehub.pipeline.repository.PipelineStepRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.task.TaskRejectedException;

/**
 * PipelineExecutionService 단위 테스트.
 *
 * <p>비동기 실행 로직(executeStep, topologicalSort 등)은 {@link PipelineAsyncRunnerTest}에서 검증한다. 이 클래스는 DAG
 * 유효성 검사와 실행 오케스트레이션(레코드 생성 → asyncRunner 위임)만 검증한다.
 */
@ExtendWith(MockitoExtension.class)
class PipelineExecutionServiceTest {

  @Mock PipelineStepRepository stepRepository;
  @Mock PipelineExecutionRepository executionRepository;
  @Mock PipelineExecutionRegistry executionRegistry;
  @Mock PipelineRepository pipelineRepository;
  @Mock PipelineAsyncRunner asyncRunner;
  @Mock AuditLogService auditLogService;
  @Mock UserRepository userRepository;
  @Mock ApplicationEventPublisher eventPublisher;

  /** 관문은 끈 채(상한 0) 진짜 객체로 둔다 — 곧바로 제출하는 예전 경로를 그대로 검증한다(WD-439). */
  @Spy
  PipelineTenantAdmission tenantAdmission =
      new PipelineTenantAdmission(0, Duration.ofMinutes(30), Clock.systemUTC());

  @InjectMocks PipelineExecutionService service;

  /** 제출 지점이 실행을 등록부에 올릴 때 테넌트를 요구한다(WD-230) — HTTP 스레드가 승계해 둔 컨텍스트를 흉내 낸다. */
  @BeforeEach
  void setTenantContext() {
    TenantContext.set(7L);
    // 수동 실행 중첩 가드(WD-825)가 파이프라인 잠금·진행 중 실행 조회를 먼저 한다 — 기본은 「있고, 진행 중 실행 없음」이다.
    // 가드 자체는 PipelineManualRunGuardTest 가 실제 DB 로 검증한다.
    lenient()
        .when(pipelineRepository.lockById(anyLong()))
        .thenReturn(
            Optional.of(new PipelineRepository.LockedPipeline("P", LocalDateTime.now(), true)));
    lenient()
        .when(executionRepository.findActiveExecutionState(anyLong()))
        .thenReturn(PipelineExecutionRepository.ActiveExecutionState.NONE);
  }

  @AfterEach
  void clearTenantContext() {
    TenantContext.clear();
  }

  @Test
  void executePipeline_registersExecutionWithTenantBeforeSubmitting() {
    when(stepRepository.findByPipelineId(1L)).thenReturn(List.of(anyStep()));
    when(executionRepository.createExecution(1L, 10L, "MANUAL", null)).thenReturn(42L);
    when(pipelineRepository.findNameById(1L)).thenReturn(Optional.of("P"));

    service.executePipeline(1L, 10L);

    var order = inOrder(executionRegistry, asyncRunner);
    order.verify(executionRegistry).register(42L, 7L);
    order
        .verify(asyncRunner)
        .executeAsync(eq(1L), eq(42L), anyList(), anyMap(), anyMap(), eq(10L), anyBoolean());
    verify(executionRegistry, never()).unregister(anyLong());
  }

  @Test
  void executePipeline_whenSubmitRejected_unregistersAndRethrows() {
    when(stepRepository.findByPipelineId(1L)).thenReturn(List.of(anyStep()));
    when(executionRepository.createExecution(1L, 10L, "MANUAL", null)).thenReturn(42L);
    doThrow(new TaskRejectedException("pool full"))
        .when(asyncRunner)
        .executeAsync(any(), any(), anyList(), anyMap(), anyMap(), any(), anyBoolean());

    assertThatThrownBy(() -> service.executePipeline(1L, 10L))
        .isInstanceOf(TaskRejectedException.class);

    verify(executionRegistry).register(42L, 7L);
    verify(executionRegistry).unregister(42L);
  }

  /** 잠근 행이 비활성이면 수동·트리거를 가리지 않고 거절하고 실행 행을 만들지 않는다(WD-856). 판정이 수동 분기 안으로 되돌아가면 트리거 종류에서 실패한다. */
  @Test
  void executePipeline_inactiveLockedRow_rejectedForManualAndTrigger() {
    when(pipelineRepository.lockById(1L))
        .thenReturn(
            Optional.of(new PipelineRepository.LockedPipeline("P", LocalDateTime.now(), false)));

    assertThatThrownBy(() -> service.executePipeline(1L, 10L))
        .isInstanceOf(PipelineInactiveException.class);
    assertThatThrownBy(() -> service.executePipeline(1L, 10L, "SCHEDULE", 5L))
        .isInstanceOf(PipelineInactiveException.class);

    verify(executionRepository, never()).createExecution(any(), any(), any(), any());
  }

  /** 잠글 행이 없으면 수동·트리거 모두 없음(404)으로 거절하고 실행 행을 만들지 않는다(WD-856). */
  @Test
  void executePipeline_missingPipeline_notFoundForManualAndTrigger() {
    when(pipelineRepository.lockById(1L)).thenReturn(Optional.empty());

    assertThatThrownBy(() -> service.executePipeline(1L, 10L))
        .isInstanceOf(PipelineNotFoundException.class);
    assertThatThrownBy(() -> service.executePipeline(1L, 10L, "SCHEDULE", 5L))
        .isInstanceOf(PipelineNotFoundException.class);

    verify(executionRepository, never()).createExecution(any(), any(), any(), any());
  }

  // ------------------------------------------------------------------ //
  // validateDAG tests
  // ------------------------------------------------------------------ //

  @Test
  void validateDAG_emptySteps_noException() {
    assertThatCode(() -> service.validateDAG(List.of())).doesNotThrowAnyException();
  }

  @Test
  void validateDAG_nullSteps_noException() {
    assertThatCode(() -> service.validateDAG(null)).doesNotThrowAnyException();
  }

  @Test
  void validateDAG_singleStepNoDependencies_noException() {
    List<PipelineStepRequest> steps = List.of(step("A", List.of()));
    assertThatCode(() -> service.validateDAG(steps)).doesNotThrowAnyException();
  }

  @Test
  void validateDAG_linearDependency_noException() {
    // A -> B
    List<PipelineStepRequest> steps = List.of(step("A", List.of()), step("B", List.of("A")));
    assertThatCode(() -> service.validateDAG(steps)).doesNotThrowAnyException();
  }

  @Test
  void validateDAG_threeIndependentSteps_noException() {
    List<PipelineStepRequest> steps =
        List.of(step("A", List.of()), step("B", List.of()), step("C", List.of()));
    assertThatCode(() -> service.validateDAG(steps)).doesNotThrowAnyException();
  }

  @Test
  void validateDAG_diamondDependency_noException() {
    // A -> B, A -> C, B -> D, C -> D
    List<PipelineStepRequest> steps =
        List.of(
            step("A", List.of()),
            step("B", List.of("A")),
            step("C", List.of("A")),
            step("D", List.of("B", "C")));
    assertThatCode(() -> service.validateDAG(steps)).doesNotThrowAnyException();
  }

  @Test
  void validateDAG_cyclicDependency_throwsCyclicDependencyException() {
    // A -> B -> A
    List<PipelineStepRequest> steps = List.of(step("A", List.of("B")), step("B", List.of("A")));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(CyclicDependencyException.class)
        // WD-547: 영어 원문 대신 순환에 걸린 스텝 이름을 실은 한국어 안내.
        .hasMessage("스텝 사이에 순환 의존이 있어 실행 순서를 정할 수 없습니다. 순환에 걸린 스텝: 'A', 'B'");
  }

  @Test
  void validateDAG_selfReferencingStep_throwsCyclicDependencyException() {
    List<PipelineStepRequest> steps = List.of(step("A", List.of("A")));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(CyclicDependencyException.class)
        .hasMessage("스텝 사이에 순환 의존이 있어 실행 순서를 정할 수 없습니다. 순환에 걸린 스텝: 'A'");
  }

  /** WD-547: 순환 뒤에 매달린 후행 스텝(D)·앞선 스텝(S)은 안내에서 빼고 순환 구성원(B·C)만 싣는다. */
  @Test
  void validateDAG_cycleWithDownstreamStep_listsOnlyCycleMembers() {
    List<PipelineStepRequest> steps =
        List.of(
            step("S", List.of()),
            step("B", List.of("S", "C")),
            step("C", List.of("B")),
            step("D", List.of("C")));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(CyclicDependencyException.class)
        .hasMessage("스텝 사이에 순환 의존이 있어 실행 순서를 정할 수 없습니다. 순환에 걸린 스텝: 'B', 'C'");
  }

  /** WD-547: null 이름도 공백 이름과 같은 400 안내. */
  @Test
  void validateDAG_nullStepName_throwsIllegalArgument() {
    assertThatThrownBy(() -> service.validateDAG(List.of(step(null, List.of()))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 이름을 입력하세요.");
  }

  /** WD-547: 같은 이름 스텝 둘은 저장 UNIQUE 제약(409) 전에 400 으로 거부한다. */
  @Test
  void validateDAG_duplicateStepName_throwsIllegalArgument() {
    List<PipelineStepRequest> steps = List.of(step("A", List.of()), step("A", List.of()));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 이름 'A' 가 중복됩니다.");
  }

  // WD-586 — 없는 선행 스텝 이름은 조용히 버리지 않고 400, 공백뿐인 스텝 이름도 400.

  @Test
  void validateDAG_unknownDependencyName_throwsIllegalArgument() {
    List<PipelineStepRequest> steps = List.of(step("A", List.of("Z")), step("B", List.of()));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'A' 의 선행 스텝 'Z' 를 찾을 수 없습니다.");
  }

  @Test
  void validateDAG_dependencyNameDiffersOnlyByWhitespace_throwsIllegalArgument() {
    // 저장이 이름을 정확히 대조하므로 "A " 는 "A" 가 아니다 — 예전엔 이것도 조용히 사라졌다.
    List<PipelineStepRequest> steps = List.of(step("A", List.of()), step("B", List.of("A ")));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'B' 의 선행 스텝 'A ' 를 찾을 수 없습니다.");
  }

  @Test
  void validateDAG_blankStepName_throwsIllegalArgument() {
    assertThatThrownBy(() -> service.validateDAG(List.of(step("  ", List.of()))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 이름을 입력하세요.");
    assertThatThrownBy(() -> service.validateDAG(List.of(step("", List.of()))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 이름을 입력하세요.");
  }

  @Test
  void validateDAG_nullDependencyList_noException() {
    List<PipelineStepRequest> steps = List.of(step("A", null), step("B", List.of("A")));
    assertThatCode(() -> service.validateDAG(steps)).doesNotThrowAnyException();
  }

  /** WD-620 — 이름 대조는 정확히 일치(대소문자 구분) — 저장(saveSteps)과 같은 규칙을 그대로 지킨다. */
  @Test
  void validateDAG_dependencyNameDiffersOnlyByCase_throwsIllegalArgument() {
    List<PipelineStepRequest> steps = List.of(step("Load", List.of()), step("B", List.of("load")));
    assertThatThrownBy(() -> service.validateDAG(steps))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'B' 의 선행 스텝 'load' 를 찾을 수 없습니다.");
  }

  // ------------------------------------------------------------------ //
  // executePipeline 오케스트레이션 테스트
  // ------------------------------------------------------------------ //

  @Test
  void executePipeline_singleSqlStep_returnsExecutionIdAndCreatesStepExecution() {
    // given
    Long pipelineId = 1L;
    Long userId = 10L;
    Long executionId = 42L;
    Long stepId = 100L;
    Long stepExecId = 200L;

    PipelineStepResponse sqlStep =
        stepResponse(stepId, "step1", "SQL", "INSERT INTO data.\"t\" VALUES (1)", null, List.of());

    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of(sqlStep));
    when(executionRepository.createExecution(pipelineId, userId, "MANUAL", null))
        .thenReturn(executionId);
    when(executionRepository.createStepExecution(eq(executionId), eq(stepId), any()))
        .thenReturn(stepExecId);
    when(pipelineRepository.findNameById(pipelineId)).thenReturn(Optional.of("TestPipeline"));

    // when
    Long result = service.executePipeline(pipelineId, userId);

    // then
    assertThat(result).isEqualTo(executionId);
    verify(executionRepository).createStepExecution(eq(executionId), eq(stepId), any());
    verify(executionRepository).createExecution(pipelineId, userId, "MANUAL", null);
    // asyncRunner.executeAsync가 호출되었는지 확인
    verify(asyncRunner)
        .executeAsync(
            eq(pipelineId),
            eq(executionId),
            anyList(),
            anyMap(),
            anyMap(),
            eq(userId),
            anyBoolean());
  }

  @Test
  void executePipeline_noSteps_rejectedWithoutCreatingExecutionRecord() {
    // 스텝 0개는 아무것도 안 하고 COMPLETED 로 끝나 성공처럼 보였다 — 실행 행을 만들기 전에 거절한다(WD-1185).
    Long pipelineId = 3L;
    Long userId = 10L;

    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of());

    assertThatThrownBy(() -> service.executePipeline(pipelineId, userId))
        .isInstanceOf(PipelineHasNoStepsException.class);

    verify(executionRepository, never()).createExecution(any(), any(), any(), any());
  }

  @Test
  void executePipeline_withTriggerInfo_passesTriggeredByAndTriggerIdToRepository() {
    // given
    Long pipelineId = 5L;
    Long userId = 10L;
    Long executionId = 80L;
    String triggeredBy = "SCHEDULE";
    Long triggerId = 99L;

    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of(anyStep()));
    when(executionRepository.createExecution(pipelineId, userId, triggeredBy, triggerId))
        .thenReturn(executionId);
    when(pipelineRepository.findNameById(pipelineId)).thenReturn(Optional.of("ScheduledPipeline"));

    // when
    Long result = service.executePipeline(pipelineId, userId, triggeredBy, triggerId);

    // then
    assertThat(result).isEqualTo(executionId);
    verify(executionRepository).createExecution(pipelineId, userId, triggeredBy, triggerId);
  }

  @Test
  void executePipeline_multipleSteps_allStepExecutionRecordsCreated() {
    // given
    Long pipelineId = 6L;
    Long userId = 10L;
    Long executionId = 90L;
    Long step1Id = 110L;
    Long step2Id = 111L;

    PipelineStepResponse step1 = stepResponse(step1Id, "step1", "SQL", "SELECT 1", null, List.of());
    PipelineStepResponse step2 =
        stepResponse(step2Id, "step2", "SQL", "SELECT 2", null, List.of("step1"));

    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of(step1, step2));
    when(executionRepository.createExecution(pipelineId, userId, "MANUAL", null))
        .thenReturn(executionId);
    when(executionRepository.createStepExecution(eq(executionId), eq(step1Id), any()))
        .thenReturn(210L);
    when(executionRepository.createStepExecution(eq(executionId), eq(step2Id), any()))
        .thenReturn(211L);
    when(pipelineRepository.findNameById(pipelineId)).thenReturn(Optional.of("MultiStepPipeline"));

    // when
    service.executePipeline(pipelineId, userId);

    // then: 두 스텝 모두 실행 레코드 생성됨
    verify(executionRepository).createStepExecution(eq(executionId), eq(step1Id), any());
    verify(executionRepository).createStepExecution(eq(executionId), eq(step2Id), any());

    // asyncRunner에 의존성 맵이 올바르게 전달되는지 확인
    ArgumentCaptor<java.util.Map> depMapCaptor = ArgumentCaptor.forClass(java.util.Map.class);
    verify(asyncRunner)
        .executeAsync(
            eq(pipelineId),
            eq(executionId),
            anyList(),
            depMapCaptor.capture(),
            anyMap(),
            eq(userId),
            anyBoolean());
    java.util.Map<Long, List<Long>> capturedDepMap = depMapCaptor.getValue();
    // step2는 step1에 의존
    assertThat(capturedDepMap.get(step2Id)).containsExactly(step1Id);
    // step1은 의존성 없음
    assertThat(capturedDepMap.get(step1Id)).isEmpty();
  }

  @Test
  void executePipeline_auditLogWritten() {
    // given
    Long pipelineId = 7L;
    Long userId = 10L;
    Long executionId = 95L;

    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of(anyStep()));
    when(executionRepository.createExecution(pipelineId, userId, "MANUAL", null))
        .thenReturn(executionId);
    when(pipelineRepository.findNameById(pipelineId)).thenReturn(Optional.of("AuditPipeline"));

    // when
    service.executePipeline(pipelineId, userId);

    // then: 감사 로그 기록됨 — 설명에 실행 번호, metadata 에 실행 id·시작 주체(MANUAL)가 실린다(WD-462)
    verify(auditLogService)
        .log(
            eq(userId),
            any(),
            eq("EXECUTE"),
            eq("pipeline"),
            eq(String.valueOf(pipelineId)),
            eq("파이프라인 실행: AuditPipeline (실행 #95)"),
            any(),
            any(),
            eq("SUCCESS"),
            any(),
            argThat(
                (Object m) ->
                    m instanceof java.util.Map<?, ?> map
                        && Long.valueOf(95L).equals(map.get("executionId"))
                        && "MANUAL".equals(map.get("triggeredBy"))
                        && map.containsKey("triggerId")
                        && map.get("triggerId") == null));
  }

  @Test
  void executePipeline_triggerRun_auditRecordsTriggerKind() {
    // 트리거 실행은 트리거 유형·트리거 id 가 metadata 에 남아 수동 실행과 구분된다(WD-462)
    Long pipelineId = 7L;
    Long userId = 10L;
    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of(anyStep()));
    when(executionRepository.createExecution(pipelineId, userId, "PIPELINE_CHAIN", 33L))
        .thenReturn(120L);
    when(pipelineRepository.findNameById(pipelineId)).thenReturn(Optional.of("Downstream"));

    service.executePipeline(pipelineId, userId, "PIPELINE_CHAIN", 33L);

    verify(auditLogService)
        .log(
            eq(userId),
            any(),
            eq("EXECUTE"),
            eq("pipeline"),
            eq(String.valueOf(pipelineId)),
            eq("파이프라인 실행: Downstream (실행 #120)"),
            any(),
            any(),
            eq("SUCCESS"),
            any(),
            argThat(
                (Object m) ->
                    m instanceof java.util.Map<?, ?> map
                        && Long.valueOf(120L).equals(map.get("executionId"))
                        && "PIPELINE_CHAIN".equals(map.get("triggeredBy"))
                        && Long.valueOf(33L).equals(map.get("triggerId"))));
  }

  // ------------------------------------------------------------------ //
  // @Transactional 원자성 관련 테스트 (이슈 #191)
  // ------------------------------------------------------------------ //

  /**
   * createStepExecution 도중 예외 발생 시 asyncRunner.executeAsync가 호출되지 않음을 검증한다.
   *
   * <p>실제 트랜잭션 롤백은 Spring 통합 환경에서만 일어나지만, 비동기 실행 위임이 차단되는지는 단위 레벨에서도 검증할 수 있다. 트랜잭션 동기화가 비활성 상태(테스트
   * 환경)에서는 즉시 호출 경로를 타므로, 예외 전파로 asyncRunner 미호출 여부를 확인한다.
   */
  @Test
  void executePipeline_createStepExecutionThrows_asyncRunnerNotCalled() {
    // given: 두 스텝 중 두 번째 스텝 실행 레코드 생성 시 예외 발생
    Long pipelineId = 8L;
    Long userId = 10L;
    Long executionId = 100L;
    Long step1Id = 120L;
    Long step2Id = 121L;

    PipelineStepResponse step1 = stepResponse(step1Id, "step1", "SQL", "SELECT 1", null, List.of());
    PipelineStepResponse step2 =
        stepResponse(step2Id, "step2", "SQL", "SELECT 2", null, List.of("step1"));

    when(stepRepository.findByPipelineId(pipelineId)).thenReturn(List.of(step1, step2));
    when(executionRepository.createExecution(pipelineId, userId, "MANUAL", null))
        .thenReturn(executionId);
    when(executionRepository.createStepExecution(eq(executionId), eq(step1Id), any()))
        .thenReturn(220L);
    // 두 번째 스텝 실행 레코드 생성 시 DB 오류 시뮬레이션
    when(executionRepository.createStepExecution(eq(executionId), eq(step2Id), any()))
        .thenThrow(new RuntimeException("DB connection lost"));

    // when / then: 예외가 전파되어야 한다
    assertThatThrownBy(() -> service.executePipeline(pipelineId, userId))
        .isInstanceOf(RuntimeException.class)
        .hasMessageContaining("DB connection lost");

    // asyncRunner.executeAsync는 호출되지 않아야 한다
    // (트랜잭션 컨텍스트 없는 단위 테스트 환경에서, 즉시 호출 경로이지만
    //  예외 전파로 인해 registerSynchronization 이전에 중단됨)
    verify(asyncRunner, never())
        .executeAsync(any(), any(), any(), any(), any(), any(), anyBoolean());
  }

  // ------------------------------------------------------------------ //
  // Helpers
  // ------------------------------------------------------------------ //

  private PipelineStepRequest step(String name, List<String> dependsOn) {
    return new PipelineStepRequest(name, null, "SQL", null, null, null, dependsOn);
  }

  /** 실행 가드(스텝 0개 거절, WD-1185)를 통과시키기 위한 최소 스텝 — 내용은 시험과 무관하다. */
  private PipelineStepResponse anyStep() {
    return stepResponse(100L, "step1", "SQL", "SELECT 1", null, List.of());
  }

  private PipelineStepResponse stepResponse(
      Long id,
      String name,
      String scriptType,
      String scriptContent,
      Long outputDatasetId,
      List<String> dependsOnStepNames) {
    return new PipelineStepResponse(
        id,
        name,
        null,
        scriptType,
        scriptContent,
        outputDatasetId,
        null,
        List.of(),
        dependsOnStepNames,
        0,
        "REPLACE",
        null,
        null,
        null,
        null);
  }
}
