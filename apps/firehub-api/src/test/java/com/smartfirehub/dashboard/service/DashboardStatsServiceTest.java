package com.smartfirehub.dashboard.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatNoException;

import com.smartfirehub.dashboard.dto.ActivityFeedResponse;
import com.smartfirehub.dashboard.dto.ActivityFeedResponse.ActivityItem;
import com.smartfirehub.dashboard.dto.DashboardStatsResponse;
import com.smartfirehub.dashboard.dto.RecentImportResponse;
import com.smartfirehub.dashboard.job.PipelineExecutionTtlJob;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.LocalDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * DashboardService 통합 테스트 — getStats() 및 활동 피드의 숫자 아닌·null resource_id 행(T1) 케이스 중심.
 *
 * <p>DashboardHealthTest가 getSystemHealth/getAttentionItems/getActivityFeed를 커버하므로, 이 클래스는
 * getStats()와 T1(숫자 아닌·null resource_id 감사 행이 예외 없이 걸러짐) 케이스를 집중 검증한다.
 *
 * <p>각 테스트는 @Transactional로 롤백되어 데이터 격리를 보장한다.
 */
@Transactional
class DashboardStatsServiceTest extends IntegrationTestBase {

  @Autowired private DashboardService dashboardService;

  @Autowired private DSLContext dsl;

  @Autowired private PipelineExecutionTtlJob ttlJob;

  private Long testUserId;
  private Long sourcePipeline1Id;
  private Long sourcePipeline2Id;
  private Long activeSourceDatasetId;
  private Long activeDerivedDatasetId;

  /**
   * 각 테스트 전 공통 데이터 셋업.
   *
   * <p>SOURCE 데이터셋 1개, DERIVED 데이터셋 1개, 활성 파이프라인 1개, 비활성 파이프라인 1개를 삽입한다.
   */
  @BeforeEach
  void setUp() {
    // 공유 테스트 DB(smartfirehub_test)에 다른 테스트가 커밋해 누적된 audit_log/pipeline_execution 이
    // activity feed·recentImports 의 상위 페이지를 잠식한다(특히 미해결 PIPELINE_FAILED 가 상단 고정).
    // 그 결과 갓 시드한 이벤트가 page 0(size 50)에서 밀려나 "피드에 나타나는가" 류 단언이 누적량에
    // 따라 비결정적으로 실패한다(날짜가 아니라 누적이 원인). 각 테스트를 깨끗한 기준선에서 시작하도록
    // 관련 테이블을 FK 순서로 비운다. @Transactional 이라 롤백되어 영속 데이터엔 영향이 없다.
    dsl.deleteFrom(PIPELINE_STEP_EXECUTION).execute();
    dsl.deleteFrom(TRIGGER_EVENT).execute();
    dsl.deleteFrom(PIPELINE_EXECUTION).execute();
    dsl.deleteFrom(AUDIT_LOG).execute();

    // 테스트용 사용자 생성 (nano time으로 유니크 보장)
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "statstest_" + System.nanoTime())
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Stats Test User")
            .set(USER.EMAIL, "statstest_" + System.nanoTime() + "@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();

    // 보안 등급(Task 3 A1~A4): 홈 통계·건강도·활동은 요청 사용자가 볼 수 있는 데이터셋만 싣는다 — 테스트 사용자를 기본 테넌트
    // USER(기본=내부) 멤버로 만들고 인증 주체로 세운다. 인증이 없으면 아무것도 못 보는 자격(fail-closed)이라 데이터셋 항목이 0 이 된다.
    com.smartfirehub.support.TenantRlsTestSupport.insertActiveMembership(
        dsl, testUserId, DEFAULT_TEST_TENANT_ID);
    dsl.execute(
        "insert into user_role (user_id, role_id) select ?, id from role where name = 'USER'",
        testUserId);
    org.springframework.security.core.context.SecurityContextHolder.getContext()
        .setAuthentication(
            new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                testUserId,
                null,
                // 파이프라인 항목을 검증하므로 pipeline:read 를 준다 — 없으면 홈은 파이프라인을 싣지 않는다(WD-272)
                List.of(
                    new org.springframework.security.core.authority.SimpleGrantedAuthority(
                        "pipeline:read"))));

    // SOURCE 데이터셋 삽입
    activeSourceDatasetId =
        dsl.insertInto(DATASET)
            .set(DATASET.NAME, "Source Dataset " + System.nanoTime())
            .set(DATASET.TABLE_NAME, "src_tbl_" + System.nanoTime())
            .set(DATASET.STORAGE_TYPE, "TABLE")
            .set(DATASET.ORIGIN_TYPE, "SOURCE")
            .set(DATASET.CREATED_BY, testUserId)
            .returning(DATASET.ID)
            .fetchOne()
            .getId();

    // DERIVED 데이터셋 삽입
    activeDerivedDatasetId =
        dsl.insertInto(DATASET)
            .set(DATASET.NAME, "Derived Dataset " + System.nanoTime())
            .set(DATASET.TABLE_NAME, "drv_tbl_" + System.nanoTime())
            .set(DATASET.STORAGE_TYPE, "TABLE")
            .set(DATASET.ORIGIN_TYPE, "DERIVED")
            .set(DATASET.CREATED_BY, testUserId)
            .returning(DATASET.ID)
            .fetchOne()
            .getId();

    // 활성 파이프라인 1
    sourcePipeline1Id =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Active Pipeline A " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, true)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();

    // 활성 파이프라인 2
    sourcePipeline2Id =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Active Pipeline B " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, true)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();
  }

  // ======================================================================
  // getStats() — 카운트 검증
  // ======================================================================

  /**
   * getStats()가 null 없이 정상 응답 객체를 반환하는지 기본 검증.
   *
   * <p>DB에 데이터가 있을 때 응답의 모든 필드가 non-null이어야 한다.
   */
  @org.junit.jupiter.api.AfterEach
  void clearAuthentication() {
    org.springframework.security.core.context.SecurityContextHolder.clearContext();
  }

  @Test
  void getStats_returnsNonNullResponse() {
    DashboardStatsResponse stats = dashboardService.getStats();

    assertThat(stats).isNotNull();
    assertThat(stats.recentImports()).isNotNull();
    assertThat(stats.recentExecutions()).isNotNull();
  }

  /**
   * setUp에서 삽입한 SOURCE/DERIVED 데이터셋이 각 카운트에 포함되는지 검증.
   *
   * <p>다른 테스트 데이터가 DB에 존재할 수 있으므로 greaterThanOrEqualTo로 검증한다.
   */
  @Test
  void getStats_datasetCounts_includeSetupData() {
    DashboardStatsResponse stats = dashboardService.getStats();

    // 전체 = SOURCE + DERIVED 이상이어야 함
    assertThat(stats.totalDatasets()).isGreaterThanOrEqualTo(2);
    assertThat(stats.sourceDatasets()).isGreaterThanOrEqualTo(1); // activeSourceDataset 포함
    assertThat(stats.derivedDatasets()).isGreaterThanOrEqualTo(1); // activeDerivedDataset 포함
    // totalDatasets >= sourceDatasets + derivedDatasets
    assertThat(stats.totalDatasets())
        .isGreaterThanOrEqualTo(stats.sourceDatasets() + stats.derivedDatasets());
  }

  /** setUp에서 삽입한 활성 파이프라인 2개가 카운트에 포함되는지 검증. */
  @Test
  void getStats_pipelineCounts_includeSetupData() {
    DashboardStatsResponse stats = dashboardService.getStats();

    assertThat(stats.totalPipelines()).isGreaterThanOrEqualTo(2);
    assertThat(stats.activePipelines()).isGreaterThanOrEqualTo(2);
    // 비활성 파이프라인 추가 후 active는 변하지 않아야 함 (transaction 내)
    dsl.insertInto(PIPELINE)
        .set(PIPELINE.NAME, "Inactive Pipeline " + System.nanoTime())
        .set(PIPELINE.IS_ACTIVE, false)
        .set(PIPELINE.CREATED_BY, testUserId)
        .execute();

    DashboardStatsResponse statsAfter = dashboardService.getStats();
    assertThat(statsAfter.totalPipelines()).isEqualTo(stats.totalPipelines() + 1);
    assertThat(statsAfter.activePipelines()).isEqualTo(stats.activePipelines());
  }

  // ======================================================================
  // getStats() — recentImports 상태 매핑 검증
  // ======================================================================

  /**
   * audit_log의 IMPORT SUCCESS 결과가 recentImports에서 "COMPLETED"로 변환되는지 검증.
   *
   * <p>DashboardService.getStats()는 SUCCESS → COMPLETED, FAILURE → FAILED로 매핑한다.
   */
  @Test
  void getStats_recentImports_successMappedToCompleted() {
    // 테스트 데이터: IMPORT SUCCESS audit_log 삽입
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(30))
        .execute();

    DashboardStatsResponse stats = dashboardService.getStats();

    // 방금 삽입한 import가 recentImports에 포함되고 status="COMPLETED"여야 함
    List<RecentImportResponse> imports = stats.recentImports();
    assertThat(imports).isNotEmpty();

    boolean hasCompleted =
        imports.stream().anyMatch(imp -> imp.id() != null && "COMPLETED".equals(imp.status()));
    assertThat(hasCompleted).isTrue();
    // WD-1958: 행 링크가 갈 데이터셋 id 는 감사 로그 id 가 아니라 임포트한 데이터셋이다
    assertThat(imports)
        .extracting(RecentImportResponse::datasetId)
        .containsExactly(activeSourceDatasetId);
  }

  /** audit_log의 IMPORT FAILURE 결과가 recentImports에서 "FAILED"로 변환되는지 검증. */
  @Test
  void getStats_recentImports_failureMappedToFailed() {
    // 테스트 데이터: IMPORT FAILURE audit_log 삽입
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "FAILURE")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(10))
        .execute();

    DashboardStatsResponse stats = dashboardService.getStats();

    List<RecentImportResponse> imports = stats.recentImports();
    assertThat(imports).isNotEmpty();

    boolean hasFailed = imports.stream().anyMatch(imp -> "FAILED".equals(imp.status()));
    assertThat(hasFailed).isTrue();
  }

  /**
   * recentImports는 최대 5건만 반환하는지 검증.
   *
   * <p>6개 이상의 IMPORT 로그가 있어도 최신 5건만 반환해야 한다.
   */
  @Test
  void getStats_recentImports_limitedToFive() {
    // IMPORT 로그 6개 삽입 (같은 데이터셋, 시간 다르게)
    for (int i = 0; i < 6; i++) {
      dsl.insertInto(AUDIT_LOG)
          .set(AUDIT_LOG.USER_ID, testUserId)
          .set(AUDIT_LOG.USERNAME, "statstest")
          .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
          .set(AUDIT_LOG.RESOURCE, "dataset")
          .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
          .set(AUDIT_LOG.RESULT, "SUCCESS")
          .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusHours(i + 1))
          .execute();
    }

    DashboardStatsResponse stats = dashboardService.getStats();

    // 최대 5건 제한
    assertThat(stats.recentImports()).hasSizeLessThanOrEqualTo(5);
  }

  /** recentImports는 최신순(action_time DESC)으로 정렬되는지 검증. */
  @Test
  void getStats_recentImports_orderedByTimeDesc() {
    // 시간 간격을 두고 2개 삽입
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusHours(2))
        .execute();

    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "FAILURE")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(30))
        .execute();

    DashboardStatsResponse stats = dashboardService.getStats();

    List<RecentImportResponse> imports = stats.recentImports();
    if (imports.size() >= 2) {
      // 첫 번째가 더 최신이어야 함
      assertThat(imports.get(0).createdAt()).isAfterOrEqualTo(imports.get(1).createdAt());
    }
  }

  // ======================================================================
  // getStats() — recentExecutions 검증
  // ======================================================================

  /** recentExecutions는 최대 5건만 반환하는지 검증. */
  @Test
  void getStats_recentExecutions_limitedToFive() {
    // pipeline_execution 6개 삽입
    for (int i = 0; i < 6; i++) {
      dsl.insertInto(PIPELINE_EXECUTION)
          .set(PIPELINE_EXECUTION.PIPELINE_ID, sourcePipeline1Id)
          .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
          .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
          .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(i + 1))
          .set(PIPELINE_EXECUTION.STARTED_AT, LocalDateTime.now().minusHours(i + 1))
          .set(PIPELINE_EXECUTION.COMPLETED_AT, LocalDateTime.now().minusHours(i).minusMinutes(50))
          .execute();
    }

    DashboardStatsResponse stats = dashboardService.getStats();

    // 최대 5건 제한
    assertThat(stats.recentExecutions()).hasSizeLessThanOrEqualTo(5);
  }

  /** recentExecutions는 최신순(created_at DESC)으로 정렬되는지 검증. */
  @Test
  void getStats_recentExecutions_orderedByTimeDesc() {
    // 2개 삽입
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, sourcePipeline1Id)
        .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(3))
        .execute();

    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, sourcePipeline2Id)
        .set(PIPELINE_EXECUTION.STATUS, "FAILED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(1))
        .execute();

    DashboardStatsResponse stats = dashboardService.getStats();

    List<com.smartfirehub.dashboard.dto.RecentExecutionResponse> execs = stats.recentExecutions();
    if (execs.size() >= 2) {
      assertThat(execs.get(0).createdAt()).isAfterOrEqualTo(execs.get(1).createdAt());
    }
    // WD-1958: 행 링크가 갈 파이프라인 id 는 그 실행의 파이프라인이다(최신이 앞)
    assertThat(execs)
        .extracting(com.smartfirehub.dashboard.dto.RecentExecutionResponse::pipelineId)
        .containsExactly(sourcePipeline2Id, sourcePipeline1Id);
  }

  // ======================================================================
  // T1: 숫자 아닌·null resource_id 감사 행이 예외 없이 걸러지는 케이스
  // ======================================================================

  /**
   * T1 케이스 — dashboard resource 감사 행(숫자 resource_id)은 피드에 실리지 않는다.
   *
   * <p>피드 조회는 resource 가 "dataset" 인 행만 고르므로(WD-464) "dashboard" 행은 걸러진다. 조인은 숫자인 resource_id 만
   * bigint 로 바꾸는 가드 식으로 하므로 cast 예외도 없다 — 숫자 아닌 dataset resource_id 는 아래
   * getActivityFeed_nonNumericDatasetResourceId_doesNotThrowAfterFix 가 본다.
   */
  @Test
  void getActivityFeed_dashboardResourceRow_isNotInFeed() {
    // "dashboard" CREATE 이벤트 삽입
    // dashboard resource는 dataset join 대상이 아니므로 피드 조회에서 걸러지는 경로
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "CREATE")
        .set(AUDIT_LOG.RESOURCE, "dashboard")
        .set(AUDIT_LOG.RESOURCE_ID, "999") // 유효한 숫자로 변경하여 cast 실패 없이 동작 검증
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(5))
        .execute();

    // dashboard 행은 피드 질의에서 빠지므로(WD-464) 예외 없이 끝나고 그 행 항목도 없다
    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 50);
    assertThat(feed.items())
        .extracting(ActivityItem::title)
        .noneMatch(t -> t.contains("dashboard"));
  }

  /**
   * T1 케이스 — resource_id가 null일 때 NPE 없이 처리되는지 검증.
   *
   * <p>AL_RESOURCE_ID가 null이어도 가드 식이 null 로 두어 쿼리는 정상 실행되고, resource 가 "dashboard" 라 피드 조회에서
   * 걸러진다(WD-464) — 예외 없이 끝나야 한다.
   */
  @Test
  void getActivityFeed_nullResourceIdDashboardRow_isNotInFeed() {
    // resource_id가 null인 dashboard CREATE 이벤트 삽입
    // cast(null as bigint) = null → join 조건 false → 쿼리 정상 실행
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "CREATE")
        .set(AUDIT_LOG.RESOURCE, "dashboard")
        .set(AUDIT_LOG.RESOURCE_ID, (String) null)
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(5))
        .execute();

    // null resource_id는 DataException 없이 처리되고 그 행 항목·id 폴백 제목도 없다
    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 50);
    assertThat(feed.items()).extracting(ActivityItem::title).noneMatch(t -> t.contains("#null"));
  }

  /**
   * 버그 수정 검증 — dataset resource의 비숫자 resource_id가 있어도 DataException 없이 처리됨.
   *
   * <p>수정 전: LEFT JOIN ON의 cast(resource_id as bigint) 실패로 DataException 발생. 수정 후: CASE WHEN 정규식
   * 가드로 비숫자 값은 NULL로 처리되어 쿼리 정상 실행.
   */
  @Test
  void getActivityFeed_nonNumericDatasetResourceId_doesNotThrowAfterFix() {
    // resource_id가 숫자가 아닌 IMPORT 이벤트 삽입 (수정 전에는 DataException 발생)
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, "invalid-id") // 비숫자 값 — 수정 후 NULL 처리
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(5))
        .execute();

    // 수정 후: DataException 없이 정상 완료
    assertThatNoException().isThrownBy(() -> dashboardService.getActivityFeed(null, null, 0, 50));
  }

  // ======================================================================
  // getActivityFeed() — dashboard CREATE 이벤트 검증
  // ======================================================================

  /**
   * dashboard CREATE 감사 행은 activity feed 에 싣지 않는다(WD-464). 분석 대시보드 작성자 감사가 이 행을 남기기 시작했는데, 피드는 조회자
   * 가시성을 보지 않아 비공개 대시보드 생성이 모든 사람 피드에 보이게 된다.
   */
  @Test
  void getActivityFeed_dashboardCreateEvent_isNotInFeed() {
    // dashboard CREATE audit_log (resource_id는 유효한 숫자)
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "CREATE")
        .set(AUDIT_LOG.RESOURCE, "dashboard")
        .set(AUDIT_LOG.RESOURCE_ID, "999")
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(10))
        .execute();

    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 50);

    boolean hasDashboardCreated =
        feed.items().stream().anyMatch(i -> "DASHBOARD_CREATED".equals(i.eventType()));
    assertThat(hasDashboardCreated).isFalse();
  }

  /** dataset CREATE 이벤트가 activity feed에 DATASET_CREATED 타입으로 포함되는지 검증. */
  @Test
  void getActivityFeed_datasetCreateEvent_appearsInFeed() {
    // dataset CREATE audit_log
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, "CREATE")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusMinutes(15))
        .execute();

    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 50);

    List<ActivityItem> datasetCreatedItems =
        feed.items().stream().filter(i -> "DATASET_CREATED".equals(i.eventType())).toList();
    assertThat(datasetCreatedItems).isNotEmpty();
    assertThat(datasetCreatedItems.get(0).entityType()).isEqualTo("DATASET");
    assertThat(datasetCreatedItems.get(0).severity()).isEqualTo("INFO");
    assertThat(datasetCreatedItems.get(0).isResolved()).isTrue();
  }

  // ======================================================================
  // getActivityFeed() — isResolved 검증
  // ======================================================================

  /**
   * FAILED 파이프라인 실행 이후 COMPLETED가 오면 isResolved=true로 표시되는지 검증.
   *
   * <p>그 실패보다 뒤에 만든 COMPLETED 실행이 있으면 FAILED 이벤트도 isResolved=true여야 한다.
   */
  @Test
  void getActivityFeed_failedPipelineWithLaterSuccess_isResolved() {
    // FAILED 실행 (오래된 것)
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, sourcePipeline1Id)
        .set(PIPELINE_EXECUTION.STATUS, "FAILED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(2))
        .execute();

    // COMPLETED 실행 (최신)
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, sourcePipeline1Id)
        .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(1))
        .execute();

    // isResolved=true 항목은 정렬 후미로 밀리므로 충분히 큰 size 사용
    ActivityFeedResponse feed = dashboardService.getActivityFeed("PIPELINE", null, 0, 10000);

    // sourcePipeline1의 FAILED 이벤트는 이후 COMPLETED가 있으므로 isResolved=true
    List<ActivityItem> failedItems =
        feed.items().stream()
            .filter(i -> "PIPELINE_FAILED".equals(i.eventType()))
            .filter(i -> sourcePipeline1Id.equals(i.entityId()))
            .toList();

    assertThat(feed.items()).as("total items in feed").isNotEmpty();
    assertThat(failedItems)
        .as("PIPELINE_FAILED items for pipeline %s", sourcePipeline1Id)
        .isNotEmpty();
    assertThat(failedItems).allMatch(ActivityItem::isResolved);
  }

  /** FAILED 파이프라인이 아직 복구되지 않았으면 isResolved=false여야 함. */
  @Test
  void getActivityFeed_failedPipelineWithNoLaterSuccess_isNotResolved() {
    // FAILED 실행만 있음
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, sourcePipeline2Id)
        .set(PIPELINE_EXECUTION.STATUS, "FAILED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(1))
        .execute();

    ActivityFeedResponse feed = dashboardService.getActivityFeed("PIPELINE", null, 0, 50);

    List<ActivityItem> failedItems =
        feed.items().stream()
            .filter(i -> "PIPELINE_FAILED".equals(i.eventType()))
            .filter(i -> sourcePipeline2Id.equals(i.entityId()))
            .toList();

    assertThat(failedItems).isNotEmpty();
    // 복구 실행 없으므로 isResolved=false
    assertThat(failedItems).allMatch(i -> !i.isResolved());
  }

  // ======================================================================
  // getActivityFeed() — 필터를 조회 상한(500)보다 먼저 적용(WD-1951)
  // ======================================================================

  /** 주어진 상태·시각의 실행 한 건을 만든다 — 상한 시험에서 많은 행을 넣으려고 묶었다. */
  private void insertExecution(Long pipelineId, String status, LocalDateTime createdAt) {
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, pipelineId)
        .set(PIPELINE_EXECUTION.STATUS, status)
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, createdAt)
        .execute();
  }

  /** 원천 데이터셋의 감사 한 건(임포트·생성)을 만든다. */
  private void insertDatasetAudit(String actionType, String result, LocalDateTime actionTime) {
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "statstest")
        .set(AUDIT_LOG.ACTION_TYPE, actionType)
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, activeSourceDatasetId.toString())
        .set(AUDIT_LOG.RESULT, result)
        .set(AUDIT_LOG.ACTION_TIME, actionTime)
        .execute();
  }

  /** 첫 페이지를 크게 읽는다. */
  private ActivityFeedResponse filteredFeed(String type, String severity) {
    return dashboardService.getActivityFeed(type, severity, 0, 100);
  }

  /** 뒤에 성공이 500건을 넘게 쌓여도 「실패」 필터에는 앞선 실패가 나오고, 해결 여부는 그 뒤의 성공 실행을 따른다. */
  @Test
  void activityFeed_failedFilter_findsFailuresBeyondCap() {
    LocalDateTime now = LocalDateTime.now();
    Long recoveredPipelineId =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Recovered Pipeline C " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, true)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();
    insertExecution(sourcePipeline1Id, "FAILED", now.minusDays(3));
    insertExecution(recoveredPipelineId, "FAILED", now.minusDays(5));
    insertExecution(recoveredPipelineId, "COMPLETED", now.minusDays(4));
    insertDatasetAudit("IMPORT", "FAILURE", now.minusDays(4));
    for (int i = 1; i <= 501; i++) {
      insertExecution(sourcePipeline2Id, "COMPLETED", now.minusSeconds(i));
      insertDatasetAudit("IMPORT", "SUCCESS", now.minusSeconds(i));
    }

    ActivityFeedResponse critical = filteredFeed(null, "CRITICAL");

    assertThat(critical.totalCount()).isEqualTo(3);
    ActivityItem first = critical.items().get(0);
    assertThat(first.entityId()).isEqualTo(sourcePipeline1Id);
    assertThat(first.isResolved()).isFalse();
    // C 의 마지막 COMPLETED 는 「실패」 목록에 없지만 해결로 판정해야 한다
    assertThat(critical.items())
        .filteredOn(
            i -> "PIPELINE".equals(i.entityType()) && recoveredPipelineId.equals(i.entityId()))
        .singleElement()
        .extracting(ActivityItem::isResolved)
        .isEqualTo(true);
    assertThat(critical.items()).extracting(ActivityItem::eventType).contains("IMPORT_FAILED");

    assertThat(filteredFeed("PIPELINE", "CRITICAL").totalCount()).isEqualTo(2);
    assertThat(filteredFeed("IMPORT", "CRITICAL").totalCount()).isEqualTo(1);
    assertThat(filteredFeed("DATASET", "CRITICAL").totalCount()).isEqualTo(1);
    assertThat(filteredFeed(null, "critical").totalCount()).isEqualTo(3);
    assertThat(filteredFeed(null, "WARNING").totalCount()).isZero();
    assertThat(filteredFeed("UNKNOWN", null).totalCount()).isZero();
    // 「정보」는 실패가 아닌 것만
    assertThat(filteredFeed(null, "INFO").items())
        .isNotEmpty()
        .extracting(ActivityItem::severity)
        .containsOnly("INFO");
  }

  /** 실패 뒤에 RUNNING·CANCELLED 만 있으면 아직 성공한 적이 없으므로 미해결이다. */
  @Test
  void activityFeed_failedThenRunning_staysUnresolved() {
    LocalDateTime now = LocalDateTime.now();
    insertExecution(sourcePipeline1Id, "FAILED", now.minusHours(2));
    insertExecution(sourcePipeline1Id, "RUNNING", now.minusHours(1));
    insertExecution(sourcePipeline2Id, "FAILED", now.minusHours(2));
    insertExecution(sourcePipeline2Id, "CANCELLED", now.minusHours(1));

    ActivityFeedResponse critical = filteredFeed(null, "CRITICAL");

    assertThat(critical.items())
        .hasSize(2)
        .extracting(ActivityItem::isResolved)
        .containsOnly(false);
  }

  /** 성공으로 복구된 실패는 그 뒤에 다시 돌거나 취소돼도 해결로 남는다(WD-1951 리뷰 후속). */
  @ParameterizedTest
  @ValueSource(strings = {"RUNNING", "CANCELLED"})
  void activityFeed_recoveredThenRunAgain_staysResolved(String laterStatus) {
    LocalDateTime now = LocalDateTime.now();
    insertExecution(sourcePipeline1Id, "FAILED", now.minusHours(3));
    insertExecution(sourcePipeline1Id, "COMPLETED", now.minusHours(2));
    insertExecution(sourcePipeline1Id, laterStatus, now.minusHours(1));

    assertThat(filteredFeed(null, "CRITICAL").items())
        .singleElement()
        .extracting(ActivityItem::isResolved)
        .isEqualTo(true);
  }

  /** 성공 뒤에 새로 실패하면 새 실패만 미해결이고, 성공으로 복구된 옛 실패는 해결로 남는다. */
  @Test
  void activityFeed_failedAgainAfterSuccess_onlyNewFailureUnresolved() {
    LocalDateTime now = LocalDateTime.now();
    insertExecution(sourcePipeline1Id, "FAILED", now.minusHours(3));
    insertExecution(sourcePipeline1Id, "COMPLETED", now.minusHours(2));
    insertExecution(sourcePipeline1Id, "FAILED", now.minusHours(1));

    // 미해결이 위로 오므로 새 실패가 먼저다
    assertThat(filteredFeed(null, "CRITICAL").items())
        .extracting(ActivityItem::isResolved)
        .containsExactly(false, true);
  }

  /**
   * 복구된 뒤 90일 넘게 다시 돌지 않은 파이프라인도, 정리 작업이 (거듭) 돈 뒤 옛 실패가 해결로 남는다(WD-2014).
   *
   * <p>이 클래스는 {@code @Transactional} 이라 정리도 같은 트랜잭션에 합류한다. 잡의 테넌트·트랜잭션 배선은 {@code
   * PipelineExecutionTtlJobTest} 가 본다.
   */
  @Test
  void activityFeed_recoveredLongAgo_staysResolvedAfterTtlCleanup() {
    LocalDateTime now = LocalDateTime.now();
    insertExecution(sourcePipeline1Id, "FAILED", now.minusDays(102));
    insertExecution(sourcePipeline1Id, "COMPLETED", now.minusDays(101));
    insertExecution(sourcePipeline1Id, "COMPLETED", now.minusDays(100));

    assertThat(ttlJob.runOnce()).isEqualTo(1);
    assertThat(ttlJob.runOnce()).isZero();

    assertThat(filteredFeed(null, "CRITICAL").items())
        .singleElement()
        .extracting(ActivityItem::isResolved)
        .isEqualTo(true);
  }

  /** 최근 실패가 있어도 「정보」 필터에는 섞이지 않고, 진행 중·취소 실행과 성공 임포트만 나온다. */
  @Test
  void activityFeed_infoFilter_excludesRecentFailures() {
    LocalDateTime now = LocalDateTime.now();
    insertExecution(sourcePipeline1Id, "FAILED", now.minusMinutes(1));
    insertExecution(sourcePipeline1Id, "RUNNING", now.minusHours(1));
    insertExecution(sourcePipeline2Id, "CANCELLED", now.minusHours(2));
    insertDatasetAudit("IMPORT", "FAILURE", now.minusMinutes(1));
    insertDatasetAudit("IMPORT", "SUCCESS", now.minusHours(3));

    ActivityFeedResponse info = filteredFeed(null, "INFO");

    assertThat(info.totalCount()).isEqualTo(3);
    assertThat(info.items()).extracting(ActivityItem::severity).containsOnly("INFO");
  }

  /** 생성 감사가 500건 넘게 쌓여도 「임포트」 필터에는 앞선 임포트가 나온다. */
  @Test
  void activityFeed_importType_notPushedOutByCreates() {
    LocalDateTime now = LocalDateTime.now();
    insertDatasetAudit("IMPORT", "SUCCESS", now.minusDays(1));
    for (int i = 1; i <= 501; i++) {
      insertDatasetAudit("CREATE", "SUCCESS", now.minusSeconds(i));
    }

    ActivityFeedResponse imports = filteredFeed("IMPORT", null);

    assertThat(imports.totalCount()).isEqualTo(1);
    assertThat(imports.items())
        .extracting(ActivityItem::eventType)
        .containsExactly("IMPORT_COMPLETED");
  }
}
