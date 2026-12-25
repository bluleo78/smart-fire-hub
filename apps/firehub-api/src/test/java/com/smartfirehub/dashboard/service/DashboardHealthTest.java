package com.smartfirehub.dashboard.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dashboard.dto.ActivityFeedResponse;
import com.smartfirehub.dashboard.dto.ActivityFeedResponse.ActivityItem;
import com.smartfirehub.dashboard.dto.AttentionItemResponse;
import com.smartfirehub.dashboard.dto.SystemHealthResponse;
import com.smartfirehub.support.IntegrationTestBase;
import java.time.LocalDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class DashboardHealthTest extends IntegrationTestBase {

  @Autowired private DashboardService dashboardService;

  @Autowired private DSLContext dsl;

  @Autowired private com.smartfirehub.securitylevel.access.DatasetAccessGuard datasetAccessGuard;

  @Autowired private com.smartfirehub.securitylevel.access.ClearanceResolver clearanceResolver;

  private Long testUserId;
  private Long activePipeline1Id; // healthy (last exec COMPLETED)
  private Long activePipeline2Id; // failing (last exec FAILED, failing for 3h)
  private Long activePipeline3Id; // running (last exec RUNNING)
  private Long disabledPipelineId; // disabled (is_active=false)
  private Long freshDatasetId; // SOURCE, imported within 24h
  private Long staleDatasetId; // SOURCE, last imported 48h ago
  private Long criticalStaleDatasetId; // SOURCE, last imported 96h ago (CRITICAL)
  private Long
      emptyDatasetId; // SOURCE, no imports (new, has data table in pg_stat — skip empty test in CI)

  @BeforeEach
  void setUp() {
    // Create test user
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "dashtest_" + System.nanoTime())
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Dashboard Test User")
            .set(USER.EMAIL, "dashtest_" + System.nanoTime() + "@example.com")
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

    // ---- Pipelines ----

    // 1. Healthy pipeline (last exec = COMPLETED)
    activePipeline1Id =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Healthy Pipeline " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, true)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();

    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, activePipeline1Id)
        .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.STARTED_AT, LocalDateTime.now().minusHours(1))
        .set(PIPELINE_EXECUTION.COMPLETED_AT, LocalDateTime.now().minusMinutes(50))
        .execute();

    // 2. Failing pipeline (last exec = FAILED, last success was 3h ago → CRITICAL)
    activePipeline2Id =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Failing Pipeline " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, true)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();

    // Earlier success (3 hours ago)
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, activePipeline2Id)
        .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(3))
        .set(PIPELINE_EXECUTION.STARTED_AT, LocalDateTime.now().minusHours(3))
        .set(PIPELINE_EXECUTION.COMPLETED_AT, LocalDateTime.now().minusHours(3).plusMinutes(5))
        .execute();

    // Latest: FAILED (1 hour ago)
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, activePipeline2Id)
        .set(PIPELINE_EXECUTION.STATUS, "FAILED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now().minusHours(1))
        .set(PIPELINE_EXECUTION.STARTED_AT, LocalDateTime.now().minusHours(1))
        .execute();

    // 3. Running pipeline (last exec = RUNNING)
    activePipeline3Id =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Running Pipeline " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, true)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();

    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, activePipeline3Id)
        .set(PIPELINE_EXECUTION.STATUS, "RUNNING")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.STARTED_AT, LocalDateTime.now().minusMinutes(5))
        .execute();

    // 4. Disabled pipeline (is_active=false)
    disabledPipelineId =
        dsl.insertInto(PIPELINE)
            .set(PIPELINE.NAME, "Disabled Pipeline " + System.nanoTime())
            .set(PIPELINE.IS_ACTIVE, false)
            .set(PIPELINE.CREATED_BY, testUserId)
            .returning(PIPELINE.ID)
            .fetchOne()
            .getId();

    // ---- Datasets ----
    // Note: storage_type(TABLE|DOCUMENT) + origin_type(SOURCE|DERIVED|TEMP) 두 축으로 분리됨
    // We insert directly; no data schema table is created in tests (that requires DataTableService)

    // Fresh dataset: SOURCE, imported 2h ago (within 24h)
    freshDatasetId =
        dsl.insertInto(DATASET)
            .set(DATASET.NAME, "Fresh Dataset " + System.nanoTime())
            .set(DATASET.TABLE_NAME, "fresh_ds_" + System.nanoTime())
            .set(DATASET.STORAGE_TYPE, "TABLE")
            .set(DATASET.ORIGIN_TYPE, "SOURCE")
            .set(DATASET.CREATED_BY, testUserId)
            .set(DATASET.CREATED_AT, LocalDateTime.now().minusDays(7))
            .returning(DATASET.ID)
            .fetchOne()
            .getId();

    // Import SUCCESS 2h ago
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, freshDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusHours(2))
        .execute();

    // Stale dataset (WARNING: 24h~72h old import)
    staleDatasetId =
        dsl.insertInto(DATASET)
            .set(DATASET.NAME, "Stale Dataset " + System.nanoTime())
            .set(DATASET.TABLE_NAME, "stale_ds_" + System.nanoTime())
            .set(DATASET.STORAGE_TYPE, "TABLE")
            .set(DATASET.ORIGIN_TYPE, "SOURCE")
            .set(DATASET.CREATED_BY, testUserId)
            .set(DATASET.CREATED_AT, LocalDateTime.now().minusDays(7))
            .returning(DATASET.ID)
            .fetchOne()
            .getId();

    // Import SUCCESS 48h ago
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, staleDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusHours(48))
        .execute();

    // Critical stale dataset (CRITICAL: 72h+)
    criticalStaleDatasetId =
        dsl.insertInto(DATASET)
            .set(DATASET.NAME, "Critical Stale Dataset " + System.nanoTime())
            .set(DATASET.TABLE_NAME, "critical_stale_ds_" + System.nanoTime())
            .set(DATASET.STORAGE_TYPE, "TABLE")
            .set(DATASET.ORIGIN_TYPE, "SOURCE")
            .set(DATASET.CREATED_BY, testUserId)
            .set(DATASET.CREATED_AT, LocalDateTime.now().minusDays(30))
            .returning(DATASET.ID)
            .fetchOne()
            .getId();

    // Import SUCCESS 96h ago
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, criticalStaleDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusHours(96))
        .execute();
  }

  // ======================================================================
  // getSystemHealth() tests
  // ======================================================================

  @org.junit.jupiter.api.AfterEach
  void clearAuthentication() {
    org.springframework.security.core.context.SecurityContextHolder.clearContext();
  }

  @Test
  void getSystemHealth_pipelineCounts_correct() {
    SystemHealthResponse health = dashboardService.getSystemHealth();

    SystemHealthResponse.PipelineHealth ph = health.pipelineHealth();

    // At least our 4 test pipelines exist (test DB may have pre-existing data)
    assertThat(ph.total()).isGreaterThanOrEqualTo(4);
    assertThat(ph.disabled()).isGreaterThanOrEqualTo(1);
    assertThat(ph.running()).isGreaterThanOrEqualTo(1);
    assertThat(ph.failing()).isGreaterThanOrEqualTo(1);
    assertThat(ph.healthy()).isGreaterThanOrEqualTo(1);

    // Consistency: total = healthy + failing + running + disabled
    assertThat(ph.total())
        .isGreaterThanOrEqualTo(ph.healthy() + ph.failing() + ph.running() + ph.disabled());
  }

  @Test
  void getSystemHealth_datasetCounts_correct() {
    SystemHealthResponse health = dashboardService.getSystemHealth();

    SystemHealthResponse.DatasetHealth dh = health.datasetHealth();

    // We inserted at least 3 source datasets: fresh, stale, criticalStale
    assertThat(dh.total()).isGreaterThanOrEqualTo(3);
    assertThat(dh.fresh()).isGreaterThanOrEqualTo(1); // freshDataset
    assertThat(dh.stale()).isGreaterThanOrEqualTo(2); // stale + criticalStale
  }

  @Test
  void getSystemHealth_returnsNonNullResponse() {
    SystemHealthResponse health = dashboardService.getSystemHealth();

    assertThat(health).isNotNull();
    assertThat(health.pipelineHealth()).isNotNull();
    assertThat(health.datasetHealth()).isNotNull();
  }

  /**
   * #669 — 홈 대시보드 스파크라인이 실제 최근 7일 추이를 반영해야 한다.
   *
   * <p>고정 하드코딩 배열([3,5,2,8,4,6,9] 등) 대신 pipelineHealth.trend/datasetHealth.trend가 오늘 실행/임포트한 데이터를
   * 실제로 카운트해서 담는지 검증한다.
   */
  @Test
  void getSystemHealth_trend_reflectsRealActivity() {
    SystemHealthResponse before = dashboardService.getSystemHealth();
    assertThat(before.pipelineHealth().trend()).hasSize(7);
    assertThat(before.datasetHealth().trend()).hasSize(7);
    int todayPipelineCountBefore = before.pipelineHealth().trend().get(6);
    int todayDatasetCountBefore = before.datasetHealth().trend().get(6);

    // 오늘 새 파이프라인 실행 1건 추가
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, activePipeline1Id)
        .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .set(PIPELINE_EXECUTION.CREATED_AT, LocalDateTime.now())
        .execute();

    // 오늘 새 데이터셋 임포트 이력 1건 추가
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, freshDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now())
        .execute();

    // 행 편집 감사(WD-463)처럼 임포트가 아닌 데이터셋 감사 행은 추이에 세지 않는다
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "UPDATE")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, freshDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now())
        .execute();

    // WD-1567: 생성(CREATE) 감사도 추이에 센다 — UPDATE 는 세지 않는다
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "CREATE")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, freshDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "SUCCESS")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now())
        .execute();

    SystemHealthResponse after = dashboardService.getSystemHealth();

    // 마지막 원소(오늘)의 카운트가 늘어나야 한다 — 고정 배열이라면 절대 변하지 않는다
    // UPDATE 는 세지 않으므로 IMPORT 1 + CREATE 1 만 반영돼 +2 여야 한다(WD-1567).
    assertThat(after.pipelineHealth().trend().get(6)).isEqualTo(todayPipelineCountBefore + 1);
    assertThat(after.datasetHealth().trend().get(6)).isEqualTo(todayDatasetCountBefore + 2);
  }

  /**
   * WD-80 — 빈 데이터셋 수가 저장소 경유로 바뀌어도 PG 결과는 예전 {@code pg_stat_user_tables} 조인과 같다.
   *
   * <p>실제 빈 테이블 하나를 테넌트 data 스키마에 만들고(테스트 트랜잭션 안이라 롤백된다) 그 테이블을 가리키는 데이터셋을 둔다. 기대값은 예전 조인 SQL 을 같은
   * 조회자 조건으로 직접 돌려 얻는다 — 통계 갱신 지연과 무관하게 결정적이다.
   */
  @Test
  void emptyDatasets_pg_unchanged() {
    String emptyTable = "wd80_empty_" + System.nanoTime();
    String schema = com.smartfirehub.global.tenant.DataSchema.current();
    dsl.execute("CREATE TABLE \"" + schema + "\".\"" + emptyTable + "\" (id BIGINT)");
    dsl.insertInto(DATASET)
        .set(DATASET.NAME, "Empty Dataset " + System.nanoTime())
        .set(DATASET.TABLE_NAME, emptyTable)
        .set(DATASET.STORAGE_TYPE, "TABLE")
        .set(DATASET.ORIGIN_TYPE, "SOURCE")
        .set(DATASET.CREATED_BY, testUserId)
        .execute();

    // 예전 구현의 조인 그대로(같은 조회자 가시성 조건).
    org.jooq.Condition visible =
        com.smartfirehub.securitylevel.repository.jooq.JooqDatasetVisibility.condition(
            datasetAccessGuard.visibility(clearanceResolver.current()));
    int expected =
        dsl.fetchCount(
            dsl.select(DATASET.ID)
                .from(DATASET)
                .join(org.jooq.impl.DSL.table("pg_stat_user_tables").as("psu"))
                .on(
                    org.jooq
                        .impl
                        .DSL
                        .field("psu.relname", String.class)
                        .eq(DATASET.TABLE_NAME)
                        .and(org.jooq.impl.DSL.field("psu.schemaname", String.class).eq(schema)))
                .where(org.jooq.impl.DSL.field("psu.n_live_tup", Long.class).eq(0L))
                .and(visible));

    SystemHealthResponse health = dashboardService.getSystemHealth();

    assertThat(expected).isGreaterThanOrEqualTo(1);
    assertThat(health.datasetHealth().empty()).isEqualTo(expected);
  }

  // ======================================================================
  // getAttentionItems() tests
  // ======================================================================

  @Test
  void getAttentionItems_containsFailedPipeline() {
    List<AttentionItemResponse> items = dashboardService.getAttentionItems();

    List<AttentionItemResponse> pipelineFailures =
        items.stream()
            .filter(i -> "PIPELINE_FAILED".equals(i.type()))
            .filter(i -> i.entityId().equals(activePipeline2Id))
            .toList();

    assertThat(pipelineFailures).hasSize(1);
    AttentionItemResponse item = pipelineFailures.get(0);
    assertThat(item.entityType()).isEqualTo("PIPELINE");
    assertThat(item.severity()).isEqualTo("CRITICAL"); // last success was 3h ago → CRITICAL
  }

  @Test
  void getAttentionItems_sortedBySeverityThenDate() {
    List<AttentionItemResponse> items = dashboardService.getAttentionItems();

    // CRITICAL items must all come before WARNING items
    boolean seenWarning = false;
    for (AttentionItemResponse item : items) {
      if ("WARNING".equals(item.severity())) {
        seenWarning = true;
      }
      if (seenWarning) {
        assertThat(item.severity()).isNotEqualTo("CRITICAL");
      }
    }
  }

  @Test
  void getAttentionItems_failedImportWithin24h_appearsAsWarning() {
    insertFailedImport();

    List<AttentionItemResponse> items = dashboardService.getAttentionItems();

    List<AttentionItemResponse> importFailures =
        items.stream()
            .filter(i -> "IMPORT_FAILED".equals(i.type()))
            .filter(i -> i.entityId().equals(freshDatasetId))
            .toList();

    assertThat(importFailures).isNotEmpty();
    assertThat(importFailures.get(0).severity()).isEqualTo("WARNING");
    assertThat(importFailures.get(0).entityType()).isEqualTo("DATASET");
  }

  @Test
  void getAttentionItems_failedImportOlderThan24h_doesNotAppear() {
    // Insert a failed import for freshDataset that is older than 24h
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, "IMPORT")
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, freshDatasetId.toString())
        .set(AUDIT_LOG.RESULT, "FAILURE")
        .set(AUDIT_LOG.ACTION_TIME, LocalDateTime.now().minusHours(25))
        .execute();

    List<AttentionItemResponse> items = dashboardService.getAttentionItems();

    boolean hasOldImportFailure =
        items.stream()
            .filter(i -> "IMPORT_FAILED".equals(i.type()))
            .filter(i -> i.entityId().equals(freshDatasetId))
            .anyMatch(i -> i.occurredAt().isBefore(LocalDateTime.now().minusHours(24)));

    assertThat(hasOldImportFailure).isFalse();
  }

  @Test
  void getAttentionItems_disabledPipelineNotInFailureList() {
    // First, add a FAILED execution for the disabled pipeline
    dsl.insertInto(PIPELINE_EXECUTION)
        .set(PIPELINE_EXECUTION.PIPELINE_ID, disabledPipelineId)
        .set(PIPELINE_EXECUTION.STATUS, "FAILED")
        .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
        .execute();

    List<AttentionItemResponse> items = dashboardService.getAttentionItems();

    // Disabled pipeline failure should NOT appear (we only report active pipeline failures)
    boolean hasDisabledPipelineFailure =
        items.stream()
            .filter(i -> "PIPELINE_FAILED".equals(i.type()))
            .anyMatch(i -> i.entityId().equals(disabledPipelineId));

    assertThat(hasDisabledPipelineFailure).isFalse();
  }

  // ======================================================================
  // getActivityFeed() tests
  // ======================================================================

  @Test
  void getActivityFeed_noFilter_returnsMixedItems() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 50);

    assertThat(feed).isNotNull();
    assertThat(feed.items()).isNotNull();
    // We have pipeline executions and audit_log entries from setUp
    assertThat(feed.totalCount()).isGreaterThan(0);
  }

  @Test
  void getActivityFeed_typeFilterPipeline_returnsPipelineItemsOnly() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed("PIPELINE", null, 0, 50);

    assertThat(feed.items()).isNotEmpty();
    assertThat(feed.items()).allMatch(item -> "PIPELINE".equals(item.entityType()));
  }

  @Test
  void getActivityFeed_typeFilterDataset_returnsDatasetItemsOnly() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed("DATASET", null, 0, 50);

    // We have IMPORT events in audit_log
    assertThat(feed.items()).allMatch(item -> "DATASET".equals(item.entityType()));
  }

  @Test
  void getActivityFeed_severityFilterCritical_returnsCriticalOnly() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, "CRITICAL", 0, 50);

    assertThat(feed.items()).allMatch(item -> "CRITICAL".equals(item.severity()));
  }

  /** freshDataset 에 1시간 전 임포트 실패 감사 행을 넣는다 — 주의 항목·피드 「실패」 필터 시험이 함께 쓴다. */
  private void insertFailedImport() {
    insertFreshDatasetAudit("IMPORT", "FAILURE", LocalDateTime.now().minusHours(1));
  }

  /** freshDataset 에 감사 행 하나를 넣는다. */
  private void insertFreshDatasetAudit(String actionType, String result, LocalDateTime actionTime) {
    dsl.insertInto(AUDIT_LOG)
        .set(AUDIT_LOG.USER_ID, testUserId)
        .set(AUDIT_LOG.USERNAME, "dashtest")
        .set(AUDIT_LOG.ACTION_TYPE, actionType)
        .set(AUDIT_LOG.RESOURCE, "dataset")
        .set(AUDIT_LOG.RESOURCE_ID, freshDatasetId.toString())
        .set(AUDIT_LOG.RESULT, result)
        .set(AUDIT_LOG.ACTION_TIME, actionTime)
        .execute();
  }

  /** 응답 항목이 freshDataset 의 CRITICAL 임포트 실패인지 — 피드 「실패」 필터 시험의 공통 판정. */
  private boolean isFreshFailedImport(ActivityItem item) {
    return "IMPORT_FAILED".equals(item.eventType())
        && freshDatasetId.equals(item.entityId())
        && "CRITICAL".equals(item.severity());
  }

  /** WD-1938 — 화면이 실패로 보이는 임포트 실패는 「실패」(CRITICAL) 필터에서 나와야 한다(유형 「데이터셋」 조합 포함). */
  @Test
  void getActivityFeed_severityFilterCritical_includesFailedImport() {
    insertFailedImport();
    // 생성 행도 있어야 아래 「섞이지 않는다」가 실제로 걸린다(성공 임포트 행은 setUp 이 넣는다)
    insertFreshDatasetAudit("CREATE", "SUCCESS", LocalDateTime.now());

    ActivityFeedResponse all = dashboardService.getActivityFeed(null, "CRITICAL", 0, 50);
    ActivityFeedResponse datasetOnly =
        dashboardService.getActivityFeed("DATASET", "CRITICAL", 0, 50);

    assertThat(all.items()).anyMatch(this::isFreshFailedImport);
    assertThat(datasetOnly.items()).anyMatch(this::isFreshFailedImport);
    // 임포트 성공·데이터셋 생성은 「실패」에 섞이지 않는다
    assertThat(datasetOnly.items()).allMatch(i -> "IMPORT_FAILED".equals(i.eventType()));
  }

  /** WD-1938 — 임포트 실패는 CRITICAL 하나로만 분류돼 WARNING 요청에 겹쳐 나오지 않는다. */
  @Test
  void getActivityFeed_severityFilterWarning_excludesFailedImport() {
    insertFailedImport();

    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, "WARNING", 0, 50);

    assertThat(feed.items()).noneMatch(i -> "IMPORT_FAILED".equals(i.eventType()));
  }

  /** WD-1938 — 파이프라인 조회 권한이 없어도 「실패」에서 임포트 실패는 보인다. */
  @Test
  void getActivityFeed_withoutPipelineRead_criticalStillIncludesFailedImport() {
    insertFailedImport();
    // 같은 사용자를 권한 없이 다시 인증한다 — 정리는 clearAuthentication 이 맡는다
    org.springframework.security.core.context.SecurityContextHolder.getContext()
        .setAuthentication(
            new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                testUserId, null, List.of()));

    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, "CRITICAL", 0, 50);

    assertThat(feed.items()).anyMatch(this::isFreshFailedImport);
    assertThat(feed.items()).noneMatch(i -> "PIPELINE".equals(i.entityType()));
  }

  @Test
  void getActivityFeed_pagination_worksCorrectly() {
    ActivityFeedResponse page0 = dashboardService.getActivityFeed(null, null, 0, 3);
    ActivityFeedResponse page1 = dashboardService.getActivityFeed(null, null, 1, 3);

    // If totalCount > 3, we have multiple pages
    if (page0.totalCount() > 3) {
      assertThat(page0.hasMore()).isTrue();
      assertThat(page0.items()).hasSize(3);
      assertThat(page1.items()).isNotEmpty();
    }

    assertThat(page0.totalCount()).isEqualTo(page1.totalCount());
  }

  @Test
  void getActivityFeed_pagination_emptyPageBeyondTotal() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 50);
    int total = feed.totalCount();

    // Request a page well beyond the total
    ActivityFeedResponse beyondPage = dashboardService.getActivityFeed(null, null, 1000, 50);
    assertThat(beyondPage.items()).isEmpty();
    assertThat(beyondPage.totalCount()).isEqualTo(total);
    assertThat(beyondPage.hasMore()).isFalse();
  }

  @Test
  void getActivityFeed_unresolvedIssuesPinnedToTop() {
    // The failing pipeline has isResolved=false and should appear before resolved items
    ActivityFeedResponse feed = dashboardService.getActivityFeed("PIPELINE", null, 0, 50);

    List<ActivityItem> items = feed.items();
    if (items.size() < 2) return; // Not enough items to compare

    // Find first resolved and first unresolved items
    int firstUnresolvedIndex = -1;
    int firstResolvedIndex = -1;
    for (int i = 0; i < items.size(); i++) {
      if (!items.get(i).isResolved() && firstUnresolvedIndex == -1) {
        firstUnresolvedIndex = i;
      }
      if (items.get(i).isResolved() && firstResolvedIndex == -1) {
        firstResolvedIndex = i;
      }
    }

    // If both exist, unresolved must come first
    if (firstUnresolvedIndex != -1 && firstResolvedIndex != -1) {
      assertThat(firstUnresolvedIndex).isLessThan(firstResolvedIndex);
    }
  }

  @Test
  void getActivityFeed_failedPipelineHasCriticalSeverity() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed("PIPELINE", "CRITICAL", 0, 50);

    List<ActivityItem> failedItems =
        feed.items().stream().filter(i -> "PIPELINE_FAILED".equals(i.eventType())).toList();

    assertThat(failedItems).isNotEmpty();
    assertThat(failedItems).allMatch(i -> "CRITICAL".equals(i.severity()));
  }

  @Test
  void getActivityFeed_importEventsAppear() {
    ActivityFeedResponse feed = dashboardService.getActivityFeed("IMPORT", null, 0, 50);

    // We have IMPORT SUCCESS and FAILURE audit log entries from setUp
    assertThat(feed.items()).isNotEmpty();
    boolean hasImportEvent =
        feed.items().stream().anyMatch(i -> i.eventType().startsWith("IMPORT_"));
    assertThat(hasImportEvent).isTrue();
  }

  @Test
  void getActivityFeed_hasMoreFalseWhenFitsInOnePage() {
    // Request a large page that should fit all items
    ActivityFeedResponse feed = dashboardService.getActivityFeed(null, null, 0, 10000);

    assertThat(feed.hasMore()).isFalse();
    assertThat(feed.items()).hasSize(feed.totalCount());
  }

  @Test
  void getActivityFeed_allFilterReturnsAllItems() {
    ActivityFeedResponse allFeed = dashboardService.getActivityFeed("ALL", "ALL", 0, 10000);
    ActivityFeedResponse noFilterFeed = dashboardService.getActivityFeed(null, null, 0, 10000);

    assertThat(allFeed.totalCount()).isEqualTo(noFilterFeed.totalCount());
  }
}
