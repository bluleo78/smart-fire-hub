package com.smartfirehub.dashboard.repository;

import com.smartfirehub.dashboard.dto.RecentExecutionResponse;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Map;

/**
 * 홈 대시보드(통계·건강도·주의 항목·활동) 조회 쿼리 모음(WD-484).
 *
 * <p>{@code DashboardService} 의 직접 jOOQ 쿼리를 문장 그대로 옮긴 것이다. 행·집계 값만 돌려주고, 응답 DTO 조립·추이 채우기·정렬·포맷은
 * 서비스에 남는다.
 *
 * <p>클래스 단위 {@code @Transactional} 을 두지 않는다 — 서비스의 기존 트랜잭션 구간(readOnly 어노테이션·readOnly 템플릿) 안에서 불려 그
 * 트랜잭션(=RLS GUC)을 그대로 쓴다. 여기서 새 트랜잭션을 열면 Tibero 테넌트의 빈 테이블 판정을 PG 트랜잭션 밖으로 뺀 구간 나눔(WD-80)이 흐트러진다.
 *
 * <p>가시성(보안 등급)은 서비스가 {@code DatasetAccessGuard} 로 {@code DatasetVisibility} 를 만들어 넘긴다. 시간 경계(24시간
 * 전·추이 시작 시각)도 서비스가 예전과 같은 시점에 계산해 넘긴다 — 한 화면의 여러 집계가 같은 기준 시각을 쓰게 하려는 것이다.
 *
 * <p>구현은 {@code JooqDashboardStatsRepository}(jOOQ/PostgreSQL) 이다 — WD-485.
 */
public interface DashboardStatsRepository {

  /**
   * 최근 임포트 한 건 — 감사 결과값(SUCCESS/FAILURE)을 그대로 든다. 화면 상태값으로 바꾸는 것은 서비스가 한다. id 는 감사 로그 id, datasetId
   * 는 임포트 대상 데이터셋이다(홈 행 링크, WD-1958).
   */
  record RecentImportRow(
      Long id,
      Long datasetId,
      String datasetName,
      String fileName,
      String result,
      LocalDateTime actionTime) {}

  /** 마지막 실행이 실패인 활성 파이프라인 한 건 — 마지막 실패·성공 시각으로 서비스가 심각도·설명을 정한다. */
  record FailedPipelineRow(
      Long pipelineId,
      String pipelineName,
      LocalDateTime lastFailedAt,
      LocalDateTime lastSuccessAt) {}

  /** 최근 24시간 임포트 실패 한 건. */
  record FailedImportRow(Long datasetId, String datasetName, LocalDateTime occurredAt) {}

  /** 활동 피드용 파이프라인 실행 한 건. */
  record ExecutionRow(
      Long id,
      Long pipelineId,
      String pipelineName,
      String status,
      LocalDateTime createdAt,
      LocalDateTime completedAt,
      LocalDateTime startedAt) {}

  /**
   * 파이프라인에서 가장 늦게 만든 성공(COMPLETED) 실행 — 피드의 「미해결」 판정용(WD-1951).
   *
   * <p>순서는 생성 시각, 같으면 id 다(피드 조회의 정렬과 같다).
   */
  record LatestSuccess(Long pipelineId, Long executionId, LocalDateTime createdAt) {

    /** 이 성공이 주어진 실행보다 뒤에 만들어졌는지 — 실패 뒤의 성공이면 그 실패는 해결된 것이다. */
    public boolean isAfter(ExecutionRow execution) {
      int byTime = createdAt.compareTo(execution.createdAt());
      return byTime > 0 || (byTime == 0 && executionId > execution.id());
    }
  }

  /** 활동 피드용 감사 로그 한 건 — 데이터셋이 있고 볼 수 있는 이력만 담기므로 datasetName·datasetId 는 null 이 아니다(WD-1184). */
  record AuditActivityRow(
      Long id,
      String actionType,
      String resource,
      String resourceId,
      String result,
      LocalDateTime actionTime,
      String description,
      String datasetName,
      Long datasetId) {}

  /**
   * 피드에서 고른 결과. ALL 은 조건 없음(WD-1951).
   *
   * <p>실패의 정의(FAILED 실행·SUCCESS 가 아닌 임포트)는 서비스가 항목에 매기는 등급과 같아야 한다 — 어느 한쪽을 바꾸면 두 구현의 조건과 서비스를 함께
   * 바꾼다. 어긋나면 「실패」 필터에서 항목이 빠지거나 섞인다.
   */
  enum FeedOutcome {
    ALL,
    FAILED,
    NOT_FAILED
  }

  /** 조회자가 볼 수 있는 데이터셋 수(통계 카드·건강도 공용). 임시(TEMP) 데이터셋은 제외한다(WD-1482). */
  long countDatasets(DatasetVisibility visibility);

  /**
   * 조회자가 볼 수 있는 데이터셋의 종류별 수 한 묶음(WD-733) — 통계 카드가 같은 {@code dataset} 표를 세 번 훑지 않고 한 번에 센다.
   *
   * @param total 볼 수 있는 데이터셋 전부(저장 방식 무관)
   * @param source 그중 원천(TABLE·SOURCE)
   * @param derived 그중 파생(TABLE·DERIVED)
   */
  record DatasetCounts(long total, long source, long derived) {}

  /** 파이프라인 수 한 묶음(WD-733) — 통계 카드가 {@code pipeline} 표를 두 번 훑지 않고 한 번에 센다. */
  record PipelineCounts(long total, long active) {}

  /**
   * 조회자가 볼 수 있는 데이터셋의 전체·원천·파생 수를 한 번에 센다(통계 카드). 가시성 조건은 세 수에 공통이다. 임시(TEMP)는 전체 수에서도 뺀다(WD-1482).
   */
  DatasetCounts countDatasetsByKind(DatasetVisibility visibility);

  /** 전체 파이프라인 수(건강도용 — 통계 카드는 {@link #countPipelineStats}). */
  long countPipelines();

  /** 전체·활성 파이프라인 수를 한 번에 센다(통계 카드). */
  PipelineCounts countPipelineStats();

  /** 최근 임포트 상위 5건(audit_log) — 조회자가 볼 수 있는 데이터셋만. */
  List<RecentImportRow> findRecentImports(DatasetVisibility visibility);

  /** 최근 파이프라인 실행 상위 5건. */
  List<RecentExecutionResponse> findRecentExecutions();

  /** 비활성 파이프라인 수(is_active = false). */
  int countDisabledPipelines();

  /** 활성 파이프라인별 마지막 실행 상태 목록(실행 이력이 없는 파이프라인은 빠진다). */
  List<String> findLatestStatusesOfActivePipelines();

  /** 일자별 파이프라인 실행 건수(#669) — {@code trendFrom} 이후 생성된 실행만. */
  Map<LocalDate, Integer> countExecutionsByDay(LocalDateTime trendFrom);

  /** fresh: {@code freshThreshold} 이후 SUCCESS 임포트가 있는 원천 데이터셋 수. */
  int countFreshImportedDatasets(DatasetVisibility visibility, LocalDateTime freshThreshold);

  /** {@code freshThreshold} 이후 생성됐고 임포트 이력이 없는 원천 데이터셋 수(새로 만든 것 = fresh). */
  int countNewSourceDatasetsWithoutImport(
      DatasetVisibility visibility, LocalDateTime freshThreshold);

  /** stale: SUCCESS 임포트는 있으나 {@code staleThreshold} 이후에는 없는 원천 데이터셋 수. */
  int countStaleImportedDatasets(DatasetVisibility visibility, LocalDateTime staleThreshold);

  /** {@code staleThreshold} 이전에 생성됐고 임포트 이력이 전혀 없는 원천 데이터셋 수. */
  int countStaleSourceDatasetsWithoutImport(
      DatasetVisibility visibility, LocalDateTime staleThreshold);

  /**
   * 조회자가 볼 수 있는 표(TABLE) 데이터셋의 테이블 이름. 비어 있는지는 호출자가 테넌트 저장소로 판정한다(WD-80).
   *
   * <p>DOCUMENT/FILE 은 물리 테이블이 없어 판정 대상이 아니다 — 예전 pg_stat_user_tables 조인도 이들을 (테이블이 없어) 뺐으므로 PG 결과는
   * 같고, Tibero 는 없는 테이블에 대한 원격 질의를 하지 않는다. 임시(TEMP) 데이터셋도 뺀다(WD-1482).
   */
  List<String> findTableDatasetNames(DatasetVisibility visibility);

  /**
   * 일자별 데이터셋 변경 이력 건수(#669·WD-1567) — {@code trendFrom} 이후.
   *
   * <p>숨김 데이터셋의 이력은 추이에서 뺀다(볼 수 있는 것만 집계). 데이터셋 행이 없는 이력(삭제된 데이터셋)은 기존처럼 센다 — 삭제된 데이터셋은 이름·존재를 드러낼
   * 대상이 없다. 생성(CREATE)·임포트(IMPORT)만 센다 — 행 편집(UPDATE 등)도 resource=dataset 으로 감사에 남으므로(WD-463) 그 밖은
   * 세면 행 편집 한 번마다 추이가 올라간다.
   */
  Map<LocalDate, Integer> countImportsByDay(DatasetVisibility visibility, LocalDateTime trendFrom);

  /** 마지막 실행이 FAILED 인 활성 파이프라인과 그 마지막 실패·성공 시각. */
  List<FailedPipelineRow> findFailedActivePipelines();

  /** {@code since} 이후 임포트 실패 — 조회자가 볼 수 있는 데이터셋만, 최신순. */
  List<FailedImportRow> findFailedImportsSince(DatasetVisibility visibility, LocalDateTime since);

  /**
   * 피드용 최근 파이프라인 실행(최대 500건, 생성 시각 최신순). 「미해결」 판정은 이 목록이 아니라 {@link #findLatestSuccesses} 로 한다.
   *
   * <p>결과 조건은 500건 상한보다 먼저 건다(WD-1951) — 상한 뒤에 거르면 앞선 실패가 목록에서 빠진다. FAILED 는 상태가 FAILED 인 실행,
   * NOT_FAILED 는 그 밖의 모든 상태다.
   */
  List<ExecutionRow> findRecentExecutionsForFeed(FeedOutcome outcome);

  /**
   * 피드용 데이터셋 감사 이벤트(임포트·생성, 최대 500건, 최신순).
   *
   * <p>분석 대시보드 생성(CREATE·dashboard) 행은 싣지 않는다(WD-464) — 서비스 주석 참고.
   *
   * <p>데이터셋이 있고 볼 수 있는 이력만 돌려준다 — 이름·id 는 null 이 아니다(WD-1184).
   *
   * <p>임시(TEMP) 데이터셋 행은 뺀다(WD-1528) — 같은 화면의 목록·카운트와 기준을 맞춘다.
   *
   * <p>유형·결과 조건도 상한보다 먼저 건다(WD-1951). {@code importsOnly} 면 임포트 행만 읽는다. FAILED 는 결과가 SUCCESS 가 아닌
   * 임포트, NOT_FAILED 는 생성 또는 결과가 SUCCESS 인 행이다.
   */
  List<AuditActivityRow> findDatasetAuditActivities(
      DatasetVisibility visibility, boolean importsOnly, FeedOutcome outcome);

  /**
   * 파이프라인별 가장 늦은 성공 실행(COMPLETED 중 created_at DESC, id DESC 의 첫 행) — 피드의 「미해결」 판정용(WD-1951). 읽은 실행
   * 목록과 상관없이 판정하려고 따로 조회한다. 마지막 실행의 상태로 보지 않는 까닭은, 복구된 뒤 다시 돌거나 취소되면 옛 실패가 미해결로 되살아나기 때문이다. 성공한 적
   * 없는 파이프라인은 맵에 없다. 빈 입력이면 조회 없이 빈 맵(SQL {@code IN ()} 오류 방지).
   */
  Map<Long, LatestSuccess> findLatestSuccesses(Collection<Long> pipelineIds);
}
