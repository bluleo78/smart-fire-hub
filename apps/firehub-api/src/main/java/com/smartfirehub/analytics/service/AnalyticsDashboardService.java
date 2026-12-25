package com.smartfirehub.analytics.service;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.smartfirehub.analytics.dto.AddWidgetRequest;
import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.analytics.dto.ChartDataResponse;
import com.smartfirehub.analytics.dto.ChartResponse;
import com.smartfirehub.analytics.dto.CreateDashboardRequest;
import com.smartfirehub.analytics.dto.DashboardDataResponse;
import com.smartfirehub.analytics.dto.DashboardGridLimits;
import com.smartfirehub.analytics.dto.DashboardResponse;
import com.smartfirehub.analytics.dto.DashboardShareImpactResponse;
import com.smartfirehub.analytics.dto.UpdateDashboardRequest;
import com.smartfirehub.analytics.dto.UpdateWidgetLayoutRequest;
import com.smartfirehub.analytics.dto.UpdateWidgetRequest;
import com.smartfirehub.analytics.exception.ChartNotFoundException;
import com.smartfirehub.analytics.exception.DashboardNotFoundException;
import com.smartfirehub.analytics.exception.WidgetNotFoundException;
import com.smartfirehub.analytics.repository.AnalyticsDashboardRepository;
import com.smartfirehub.analytics.repository.ChartRepository;
import com.smartfirehub.analytics.repository.DashboardWidgetRepository;
import com.smartfirehub.analytics.repository.SavedQueryRepository;
import com.smartfirehub.global.config.TransactionTemplateConfig;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.naming.ResourceKind;
import com.smartfirehub.global.naming.ResourceNameGuard;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

@Service
@RequiredArgsConstructor
public class AnalyticsDashboardService {

  // 위젯 한도는 그리드 좌표 상한(DashboardGridLimits.MAX_POSITION_Y)의 근거이기도 해서 한 곳에 둔다(WD-193).
  private static final int MAX_WIDGETS_PER_DASHBOARD =
      DashboardGridLimits.MAX_WIDGETS_PER_DASHBOARD;

  private final AnalyticsDashboardRepository dashboardRepository;
  // 같은 소유자 안 이름 중복 방지(WD-824)
  private final ResourceNameGuard nameGuard;
  private final DashboardWidgetRepository widgetRepository;
  private final ChartService chartService;
  private final ChartRepository chartRepository;
  private final SavedQueryRepository savedQueryRepository;
  private final ClearanceResolver clearanceResolver;

  /** 캐시 히트 시 조회자별 감사 등급 접근 기록(실행은 chartService.executeJudged 가 한다). */
  private final GuardedSqlExecutor guardedSqlExecutor;

  /** 테넌트 저장소 판정 — Tibero 인지에 따라 대시보드 데이터 실행 구간을 나눈다(WD-207). */
  private final PipelineDataSchema pipelineDataSchema;

  /**
   * RLS GUC 가 필요한 조회 구간을 여는 readOnly 트랜잭션 템플릿 — 기존 {@code @Transactional(readOnly = true)} 와 같은 값.
   * 공용 빈({@link TransactionTemplateConfig#READ_ONLY})을 주입받는다.
   */
  @Qualifier(TransactionTemplateConfig.READ_ONLY)
  private final TransactionTemplate readOnlyTx;

  /** 작성자 본인의 생성·수정·삭제·공유 변경 감사(WD-464). */
  private final AnalyticsAuditRecorder auditRecorder;

  /** 화면 쿼리 동시 실행 상한(WD-599) — 캐시 미스의 로더가 runGated 로만 지난다(WD-625, 게이트 클래스 설명). */
  private final InteractiveQueryConcurrencyGate interactiveQueryGate;

  /** 허가·동시 로드를 기다린 뒤의 재판정 규칙(WD-684) — 차트 단건과 같은 한 벌을 쓴다(WD-689). */
  private final PermitWaitRejudger permitWaitRejudger;

  /** 수정 감사의 바뀐 항목 키 → 설명용 라벨(WD-464). 공유 여부는 따로 STATUS_CHANGE 로 남기므로 여기 없다. */
  private static final Map<String, String> AUDIT_FIELD_LABELS =
      Map.of("name", "이름", "description", "설명", "autoRefreshSeconds", "자동 새로고침");

  /**
   * 대시보드 결과 캐시 키 — 저장 쿼리 id 와 <b>그 요청에서 판정한 SQL 원문</b>. id 만 키로 쓰면 소유자가 SQL 을 바꾼 뒤(TTL 60초 안) 새 SQL
   * 로 판정을 통과한 조회자가 옛 SQL(판정받지 않은 테이블)의 결과를 캐시 히트로 받는다. 원문이 같으면 정규화본(판정·실행 문자열)도 같다 — 정규화는 결정적이다.
   */
  private record QueryCacheKey(Long savedQueryId, String sqlText) {}

  // Caffeine cache: TTL 60s, max 200 entries, keyed by (saved_query_id, 판정한 SQL 원문)
  private final Cache<QueryCacheKey, AnalyticsQueryResponse> queryResultCache =
      Caffeine.newBuilder().expireAfterWrite(60, TimeUnit.SECONDS).maximumSize(200).build();

  // RLS 가 걸린 dashboard 를 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  // mineOnly=true 면 내가 만든 대시보드만(「내 대시보드」 탭, WD-328), sharedOnly=true 면 공유 대시보드만,
  // 둘 다 없으면 내 대시보드 + 공유 대시보드.
  @Transactional(readOnly = true)
  public com.smartfirehub.global.dto.PageResponse<DashboardResponse> list(
      String search, Boolean sharedOnly, Boolean mineOnly, Long userId, int page, int size) {
    List<DashboardResponse> content =
        dashboardRepository.findAll(search, sharedOnly, mineOnly, userId, page, size);
    long total = dashboardRepository.countAll(search, sharedOnly, mineOnly, userId);
    int totalPages = (int) Math.ceil((double) total / size);
    return new com.smartfirehub.global.dto.PageResponse<>(content, page, size, total, totalPages);
  }

  @Transactional
  public DashboardResponse create(CreateDashboardRequest req, Long userId) {
    // 같은 소유자에게 같은 이름이 이미 있으면 409(WD-824) — 잠금 아래에서 검사해 동시 생성 둘이 모두 통과하지 못한다.
    nameGuard.requireUnused(
        ResourceKind.DASHBOARD,
        userId,
        req.name(),
        () -> dashboardRepository.existsByOwnerAndName(userId, req.name(), null));
    Long id = dashboardRepository.insert(req, userId);
    List<DashboardResponse.DashboardWidgetResponse> widgets = viewerWidgets(id, userId);
    DashboardResponse created =
        dashboardRepository
            .findById(id, userId, widgets)
            .orElseThrow(() -> DashboardNotFoundException.reloadFailed());
    // 감사(WD-464) — 저장이 끝난 뒤 같은 트랜잭션에서 남긴다.
    // 이 행(CREATE·dashboard)은 홈 활동 피드에 싣지 않는다(DashboardService 참고).
    auditRecorder.created(
        userId, AnalyticsAssetKind.DASHBOARD, id, created.name(), created.isShared(), null);
    return created;
  }

  // RLS 가 걸린 dashboard/dashboard_widget 을 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  // 참고(자기호출): addWidget/updateWidget 이 이 메서드를 this. 로 직접 호출하지만, 두 호출자 모두
  // 이미 @Transactional(쓰기)로 열려 있어 프록시를 안 타도 무해하다(같은 트랜잭션에 합류).
  @Transactional(readOnly = true)
  public DashboardResponse getById(Long id, Long userId) {
    List<DashboardResponse.DashboardWidgetResponse> widgets = viewerWidgets(id, userId);
    return dashboardRepository
        .findById(id, userId, widgets)
        .orElseThrow(() -> new DashboardNotFoundException());
  }

  /** 편집 충돌 안내 문구(WD-364) — 웹은 코드로 충돌 창을 띄우고, 코드를 모르는 호출부는 이 문구를 그대로 보인다. */
  static final String EDIT_CONFLICT_MESSAGE = "이 대시보드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /**
   * 대시보드 설정(이름·설명·공개·자동 새로고침)을 고친다.
   *
   * <p>응답의 {@code updatedAt} 은 저장 뒤 같은 트랜잭션에서 다시 읽은 DB 값이다 — 웹이 다음 저장의 기준 버전으로 쓴다(WD-364).
   */
  @Transactional
  public DashboardResponse update(Long id, UpdateDashboardRequest req, Long userId) {
    dashboardRepository
        .findByIdForOwner(id, userId)
        .orElseThrow(() -> new DashboardNotFoundException());
    // 낙관적 잠금(WD-364) — 소유자 확인(404) 뒤에 한다: 먼저 하면 남의 대시보드에 대한 낡은 요청이 409 를 받아 존재가 드러난다.
    // 행 잠금은 트랜잭션 끝까지 유지되어 동시에 들어온 두 저장이 같은 버전으로 둘 다 통과하지 못한다.
    LocalDateTime currentUpdatedAt =
        dashboardRepository
            .lockUpdatedAtById(id)
            .orElseThrow(() -> new DashboardNotFoundException())
            .updatedAt();
    EditConflictException.check(req.expectedUpdatedAt(), currentUpdatedAt, EDIT_CONFLICT_MESSAGE);
    // 감사 비교용 저장 전 값(WD-464) — 행 잠금 뒤에 다시 읽는다. 잠금 전 값은 기준 버전 없이 들어온 저장(AI 도구)과 동시 저장이 겹치면
    // 남의 변경이 이 저장의 바뀐 항목으로 잡힌다.
    DashboardResponse before =
        dashboardRepository
            .findByIdForOwner(id, userId)
            .orElseThrow(() -> new DashboardNotFoundException());
    // 이름이 바뀐 저장만 중복을 검사한다(WD-824) — 판정 기준·이유는 ResourceNameGuard.requireUnusedOnRename 참고. 기준값은 행 잠금
    // 뒤에 읽은 값이다.
    nameGuard.requireUnusedOnRename(
        ResourceKind.DASHBOARD,
        userId,
        before.name(),
        req.name(),
        // 개명 판정은 저장소 SQL 이 실제로 쓰는 비교 기준을 따른다(WD-1094) — PG 는 유니코드 공백까지, Tibero 는 ASCII 만.
        dashboardRepository.nameComparison(),
        () -> dashboardRepository.existsByOwnerAndName(userId, req.name(), id));
    dashboardRepository.update(id, req, userId);

    // 대시보드를 공유하면 위젯이 쓰는 차트·쿼리 중 요청자 본인 것만 함께 공유한다(WD-194).
    // 웹 설정 창은 이름만 바꿔도 isShared 를 늘 보내므로, 재저장마다 이 경로를 탄다.
    DashboardResponse after =
        dashboardRepository
            .findByIdForOwner(id, userId)
            .orElseThrow(() -> new DashboardNotFoundException());
    // 감사(WD-464) — 대시보드 자신의 변경을 먼저 남기고, 공유에 딸려 함께 공유된 차트·쿼리는 아래 공유 처리에서 남긴다.
    auditUpdate(userId, before, after);
    if (Boolean.TRUE.equals(req.isShared())) {
      shareOwnedWidgetResources(id, after.name(), userId);
    }

    List<DashboardResponse.DashboardWidgetResponse> widgets = viewerWidgets(id, userId);
    return dashboardRepository
        .findById(id, userId, widgets)
        .orElseThrow(() -> new DashboardNotFoundException());
  }

  /**
   * 대시보드 설정 수정 감사(WD-464). 저장 전후 DB 값을 비교해 바뀐 항목 이름만 모은다 — 공유 외 항목은 UPDATE 1행, 공유 여부는 STATUS_CHANGE
   * 1행. 웹 설정 창은 이름만 바꿔도 모든 항목을 보내므로, 요청이 아니라 저장된 값으로 비교해야 바뀌지 않은 항목이 기록되지 않는다.
   */
  private void auditUpdate(Long userId, DashboardResponse before, DashboardResponse after) {
    List<String> changed = new ArrayList<>();
    if (!Objects.equals(before.name(), after.name())) changed.add("name");
    if (!Objects.equals(before.description(), after.description())) changed.add("description");
    if (!Objects.equals(before.autoRefreshSeconds(), after.autoRefreshSeconds())) {
      changed.add("autoRefreshSeconds");
    }
    auditRecorder.updated(
        userId,
        AnalyticsAssetKind.DASHBOARD,
        after.id(),
        after.name(),
        changed,
        AUDIT_FIELD_LABELS);
    if (before.isShared() != after.isShared()) {
      auditRecorder.shareChanged(
          userId,
          AnalyticsAssetKind.DASHBOARD,
          after.id(),
          after.name(),
          after.isShared(),
          null,
          null);
    }
  }

  /**
   * 대시보드 공유를 켜거나 끌 때 함께 영향받는 내 차트·저장 쿼리 개수(WD-325) — 설정 창 안내 문구용.
   *
   * <p>{@link #shareOwnedWidgetResources} 와 같은 대상(위젯 차트와 그 차트들이 쓰는 쿼리 중 작성자가 요청자인 것)을 센다. 소유자만 볼 수
   * 있다 — 공유 스위치는 소유자 설정 창에만 있고, 남에게 이 개수를 보이면 대시보드 주인의 비공개 차트 수가 드러난다.
   */
  @Transactional(readOnly = true)
  public DashboardShareImpactResponse getShareImpact(Long id, Long userId) {
    dashboardRepository
        .findByIdForOwner(id, userId)
        .orElseThrow(() -> new DashboardNotFoundException());
    List<Long> chartIds =
        widgetRepository.findByDashboardId(id).stream()
            .map(DashboardResponse.DashboardWidgetResponse::chartId)
            .distinct()
            .toList();
    int[] charts = chartRepository.countOwnedBySharing(chartIds, userId);
    int[] queries =
        savedQueryRepository.countOwnedBySharing(
            chartRepository.findSavedQueryIdsByChartIds(chartIds), userId);
    return new DashboardShareImpactResponse(charts[0], queries[0], charts[1], queries[1]);
  }

  /**
   * 대시보드 위젯이 쓰는 차트·저장 쿼리 중 {@code userId} 가 만든 것만 공유로 바꾼다(WD-194).
   *
   * <p>무엇을: 위젯의 차트 id 와 그 차트들이 쓰는 저장 쿼리 id 를 모아, 각각 작성자가 요청자인 행만 is_shared=true 로 바꾼다.
   *
   * <p>왜: 대시보드는 남이 공유한 차트도 위젯으로 담을 수 있다. 예전에는 소유자 조건 없이 일괄 공유해서, 남의 비공개 쿼리나 주인이 비공개로 되돌린 차트가 대시보드
   * 저장 한 번으로 주인 모르게 공유로 바뀌었다. 남의 자원의 공유 여부는 그 주인만 정한다. 남의 차트가 비공개 쿼리를 쓰더라도 조회자 화면의 차트 데이터 경로는 쿼리
   * 가시성을 따로 보지 않으므로(차트 가시성 + 보안 등급 판정만 본다) 이 제한으로 공유 대시보드 표시가 달라지지 않는다.
   *
   * <p>위젯 추가({@link #addWidget}) 시에도 대시보드가 공유 상태면 이 메서드를 그대로 쓴다(WD-195).
   *
   * <p>이번에 실제로 비공개 → 공유로 바뀐 차트·쿼리마다 공유 켜기 감사를 남긴다(WD-464) — 작성자가 차트·쿼리 화면에서 직접 바꾸지 않았어도 공유 범위가 넓어진
   * 것이라, 감사의 공유 변경 기록에서 빠지면 「언제부터 공유됐나」를 추적할 수 없다. 이미 공유된 것은 남기지 않는다(재저장마다 이 경로를 탄다).
   *
   * @param dashboardName 감사 설명에 쓰는 대시보드 이름
   */
  private void shareOwnedWidgetResources(Long dashboardId, String dashboardName, Long userId) {
    List<Long> chartIds =
        widgetRepository.findByDashboardId(dashboardId).stream()
            .map(DashboardResponse.DashboardWidgetResponse::chartId)
            .distinct()
            .toList();
    if (chartIds.isEmpty()) {
      return;
    }
    Map<Long, String> sharedCharts = chartRepository.shareCharts(chartIds, userId);
    // 쿼리는 남의 차트가 쓰는 것까지 모으되, 리포지토리가 쿼리 작성자로 다시 거른다 — 남의 차트가 내 쿼리를 쓰면 내 쿼리는 공유된다.
    List<Long> savedQueryIds = chartRepository.findSavedQueryIdsByChartIds(chartIds);
    Map<Long, String> sharedQueries = savedQueryRepository.shareQueries(savedQueryIds, userId);
    sharedCharts.forEach(
        (chartId, chartName) ->
            auditRecorder.shareChanged(
                userId,
                AnalyticsAssetKind.CHART,
                chartId,
                chartName,
                true,
                dashboardId,
                dashboardName));
    sharedQueries.forEach(
        (queryId, queryName) ->
            auditRecorder.shareChanged(
                userId,
                AnalyticsAssetKind.QUERY,
                queryId,
                queryName,
                true,
                dashboardId,
                dashboardName));
  }

  /**
   * 조회자 기준 위젯 목록 — 조회자가 볼 수 없는 차트의 위젯은 이름·종류를 지우고 accessible=false 로 싣는다(WD-195).
   *
   * <p>무엇을: 위젯 차트 중 조회자에게 보이는(본인 소유 또는 공유) 차트를 한 번에 판정하고, 나머지 위젯은 {@link
   * DashboardResponse.DashboardWidgetResponse#withheld()} 로 바꾼다. 위치·크기는 남긴다.
   *
   * <p>왜: 예전에는 위젯 목록이 차트 가시성을 보지 않아, 공유 대시보드에 들어간 남의(또는 주인이 나중에 비공개로 돌린) 차트 이름·종류가 다른 사람 화면과 AI 도구
   * 응답에 그대로 실렸고, 같은 위젯의 데이터는 404 라 「새로고침 실패」로 깨져 보였다. 판정은 차트 단건·차트 데이터 경로와 같은
   * 규칙(ChartRepository.visibleTo)이라 "이름은 보이는데 데이터는 404" 가 생기지 않는다. 대시보드 주인에게도 같은 규칙이다 — 남이 공유했다가
   * 비공개로 돌린 차트는 주인에게도 가려지되, 위젯 삭제는 차트 가시성과 무관하게 할 수 있다.
   *
   * <p>보안 등급(원본 데이터 열람 불가)은 다른 축이다 — 그 차트는 보이는 차트라 여기서는 accessible=true 이고, 데이터 응답의 denied 로 가린다.
   */
  private List<DashboardResponse.DashboardWidgetResponse> viewerWidgets(
      Long dashboardId, Long userId) {
    List<DashboardResponse.DashboardWidgetResponse> widgets =
        widgetRepository.findByDashboardId(dashboardId);
    if (widgets.isEmpty()) {
      return widgets;
    }
    Set<Long> visibleChartIds =
        chartRepository.findVisibleIds(
            widgets.stream().map(DashboardResponse.DashboardWidgetResponse::chartId).toList(),
            userId);
    return widgets.stream()
        .map(w -> visibleChartIds.contains(w.chartId()) ? w : w.withheld())
        .toList();
  }

  @Transactional
  public void delete(Long id, Long userId) {
    // 감사에 남길 이름·공유 여부는 지우기 전에 읽어 둔다(WD-464).
    DashboardResponse target =
        dashboardRepository
            .findByIdForOwner(id, userId)
            .orElseThrow(() -> new DashboardNotFoundException());
    boolean deleted = dashboardRepository.deleteById(id, userId);
    if (!deleted) {
      throw new DashboardNotFoundException();
    }
    // 감사(WD-464) — CASCADE 로 함께 사라지는 위젯은 따로 남기지 않는다(관리자 삭제 감사와 같은 단위).
    auditRecorder.deleted(
        userId, AnalyticsAssetKind.DASHBOARD, id, target.name(), target.isShared());
  }

  public DashboardDataResponse getDashboardData(Long dashboardId, Long userId) {
    // 조회(readOnly 트랜잭션, 없으면 404) → 판정·캐시(트랜잭션 밖 — 캐시 미스의 로더만 runGated 로 허가 → 실행 구간 트랜잭션) → 위젯별 차트
    // 조회·응답 조립(readOnly 트랜잭션). 순서의 이유는 InteractiveQueryConcurrencyGate 클래스 설명.
    DashboardLoad load = readOnlyTx.execute(status -> loadDashboard(dashboardId, userId));
    DashboardExecution exec = executeDashboard(load, userId);
    return readOnlyTx.execute(status -> assembleDashboard(exec, userId));
  }

  /** 1단계 결과 — 대시보드, 위젯 상한을 적용한 위젯, 차트→저장 쿼리, 저장 쿼리→SQL 원문(미리 읽어 2단계가 DB 를 안 읽게 한다). */
  private record DashboardLoad(
      DashboardResponse dashboard,
      List<DashboardResponse.DashboardWidgetResponse> widgets,
      Map<Long, Long> chartIdToSavedQueryId,
      Map<Long, String> sqlByQuery) {}

  /** 2단계 결과 — 저장 쿼리별 실행 결과, 거부된 저장 쿼리, 조회자별 내보내기 플래그. */
  private record DashboardExecution(
      DashboardLoad load,
      Map<Long, AnalyticsQueryResponse> resultByQuery,
      java.util.Set<Long> deniedQueries,
      Map<Long, Boolean> exportByQuery) {}

  /** 1단계: 위젯·대시보드·저장 쿼리 id·SQL 을 모두 읽는다. RLS 가 걸려 있어 반드시 트랜잭션 안에서 불러야 한다. */
  private DashboardLoad loadDashboard(Long dashboardId, Long userId) {
    // 1. Load dashboard + widgets — 조회자 기준(볼 수 없는 차트는 이름을 가린 위젯, WD-195)
    List<DashboardResponse.DashboardWidgetResponse> widgets = viewerWidgets(dashboardId, userId);
    DashboardResponse dashboard =
        dashboardRepository
            .findById(dashboardId, userId, widgets)
            .orElseThrow(() -> new DashboardNotFoundException());

    // 2. Enforce widget limit — 볼 수 없는 차트의 위젯은 데이터 조립에서 먼저 뺀다(WD-195).
    // 예전에는 위젯 루프에서 건너뛰기 전에 그 차트의 저장 쿼리를 이 조회자 자격으로 판정·실행하고 감사 기록(recordDelivered)까지 남겼다 —
    // 조회자가 받지도 않는 데이터를 실행할 이유가 없다. 이 위젯은 dashboard.widgets 에 accessible=false 로 남아 자리를 지킨다.
    List<DashboardResponse.DashboardWidgetResponse> limitedWidgets =
        (widgets.size() > MAX_WIDGETS_PER_DASHBOARD
                ? widgets.subList(0, MAX_WIDGETS_PER_DASHBOARD)
                : widgets)
            .stream().filter(DashboardResponse.DashboardWidgetResponse::accessible).toList();

    // 3. Deduplicate by saved_query_id
    // Build map: chartId -> savedQueryId (via chart->savedQuery join)
    Map<Long, Long> chartIdToSavedQueryId = new HashMap<>();
    for (DashboardResponse.DashboardWidgetResponse widget : limitedWidgets) {
      Long chartId = widget.chartId();
      if (!chartIdToSavedQueryId.containsKey(chartId)) {
        Long savedQueryId = chartRepository.findSavedQueryId(chartId);
        if (savedQueryId != null) {
          chartIdToSavedQueryId.put(chartId, savedQueryId);
        }
      }
    }
    // 저장 쿼리별 SQL 원문 — 없으면 빈 문자열(기존 동작: 빈 SQL 은 빈 결과).
    Map<Long, String> sqlByQuery = new HashMap<>();
    for (Long savedQueryId : new java.util.HashSet<>(chartIdToSavedQueryId.values())) {
      sqlByQuery.put(
          savedQueryId, chartRepository.findSavedQuerySqlTextById(savedQueryId).orElse(""));
    }
    return new DashboardLoad(dashboard, limitedWidgets, chartIdToSavedQueryId, sqlByQuery);
  }

  /** 2단계: 판정·캐시·실행·recordDelivered. DB 를 직접 읽지 않으며 트랜잭션 밖에서 불린다(캐시 미스의 로더만 실행 구간을 연다). */
  private DashboardExecution executeDashboard(DashboardLoad load, Long userId) {
    // Execute each unique savedQueryId — 보안 등급(S2): 조회자 판정이 먼저, 캐시는 그 뒤(스펙 §4.2 4행).
    //
    // 캐시를 조회자 간에 공유해도 안전한 이유:
    //  (1) 캐시를 읽기 전에 매 요청 이 조회자로 SQL 을 판정하고, 캐시 키에 그 판정한 SQL 원문을 넣는다 — 히트한 결과는 반드시
    //      이 조회자가 방금 판정을 통과한 바로 그 SQL 의 결과다(SQL 이 바뀌면 다른 키라 미스).
    //  (2) 판정 단위(VIEW)는 데이터셋 전체 허용/거부뿐이다(행·열 필터 없음) — 같은 SQL 은 VIEW 를 통과한 누가 실행해도 같은 행을 본다.
    //  (3) saved_query id 는 전역 시퀀스라 테넌트 간 키 충돌이 없다.
    // 행·열 단위 필터가 생기면 (2) 가 깨지므로 키에 조회자 가시성을 넣어야 한다.
    //
    // 조회자 자격은 요청 안 칸에 둔다(WD-684) — 캐시 미스 로더가 허가를 기다린 뒤 새로 읽은 자격으로 갈아 끼워, 그 뒤에 판정하는 위젯(허가 없이 나가는 캐시
    // 히트 포함)도 대기 중 바뀐 등급을 본다. 요청 시작 때 한 번 읽은 자격을 끝까지 쓰면 앞 위젯이 기다리는 동안 등급이 낮아져도 뒤 캐시 히트가 옛 자격으로
    // 통과한다. 앞에서 이미 통과한 위젯은 끝에서 다시 판정한다(WD-689, 아래 마지막 재판정).
    ViewerClearance viewer = new ViewerClearance(clearanceResolver.resolve(userId));
    Map<Long, AnalyticsQueryResponse> resultByQuery = new HashMap<>();
    java.util.Set<Long> deniedQueries = new java.util.HashSet<>();
    // 조회자별 내보내기 플래그 — 공유 캐시(queryResultCache) 밖에 둔다. 캐시 결과에 실으면 먼저 데운 조회자의 값이 다른 조회자에게 샌다(설계 결정 5,
    // Review Focus 2). 빈 SQL·판정 없음·상한은 false(fail-closed, getOrDefault). 통과한 위젯의 값은 마지막 재판정에서 최종
    // 토큰으로 넣는다.
    Map<Long, Boolean> exportByQuery = new HashMap<>();
    // 실제 결과(캐시 히트·실행 결과)를 얻은 위젯 — 넘길 토큰과 그 토큰을 판정한 자격 세대. 감사(recordDelivered)·내보내기 플래그는 마지막 재판정 뒤에
    // 정해진다(끝에서 거부로 바뀐 위젯에 전달 감사를 남기지 않게).
    Map<Long, Passed> passed = new java.util.LinkedHashMap<>();
    // 동시 실행 상한(429)에 걸린 쿼리(WD-676) — 위젯 하나가 429 면 응답 전체를 429 로 버리던 것을 위젯별 오류로 바꾸고, 실제 결과가 하나도 없을 때만
    // 429 를 던진다(클라이언트 재시도 의미 유지).
    CodedApiException firstLimit = null;
    // 저장 쿼리 id 오름차순으로 처리한다(WD-689) — HashSet 순회 순서는 id 값·버킷 충돌에 따라 달라져 위젯 간 상호작용(앞 위젯의 허가 대기가 뒤
    // 위젯 판정에 주는 영향)을 재현·검증하기 어렵다.
    for (Long savedQueryId : new java.util.TreeSet<>(load.chartIdToSavedQueryId().values())) {
      String sqlText = load.sqlByQuery().getOrDefault(savedQueryId, "");
      if (sqlText.isBlank()) {
        // 빈 SQL 은 판정할 테이블이 없다 — 기존 동작(빈 결과)을 유지한다.
        resultByQuery.put(savedQueryId, emptyQueryResponse());
        continue;
      }
      PermitWaitRejudger.Judged judged =
          new PermitWaitRejudger.Judged(
              viewer.clearance, chartService.judge(viewer.clearance, sqlText));
      if (judged.judgment().denied()) {
        deniedQueries.add(savedQueryId);
        continue;
      }
      // 판정을 통과한 쿼리만 캐시에 닿는다. 로더는 진짜 미스일 때만 돌고 그때만 runGated(허가 → 실행 구간 트랜잭션)로 실행한다 — 모두 캐시면 허가를
      // 얻지 않고, 미스마다 허가 하나·짧은 트랜잭션 하나다. 실행하는 토큰은 허가 구간 안에서 새 자격으로 다시 판정한 토큰이다(WD-684, 판정한 그 정규화본을
      // 실행하는 판정 = 실행은 그대로) — 허가를 기다리는 동안 등급이 바뀌었을 수 있다. 로더의 429 는 런타임 예외라 Caffeine 이 감싸지 않고 캐시에
      // 남기지 않은 채 그대로 올라간다. 결과를 지역 맵에 담아 위젯 루프가 getIfPresent(만료·축출 시 null)에 의존하지 않게 한다.
      // 이 조회자가 로더를 실제로 돌렸는지(돌렸으면 실행한 재판정 토큰) — 돌렸으면 실행 지점이 감사 등급 접근을 이미 남겼다. 아니면(남이 데운 캐시, 동시
      // 로드 대기 포함) 받은 결과를 이 조회자에게 넘기는 것이므로 조회자별로 남긴다(공유 캐시 값 안에 넣지 않는다).
      GuardedSqlExecutor.AnalyticsJudgment[] executedHere = {null};
      // 결과를 이 조회자에게 넘길 때 감사·내보내기 플래그에 쓰는 토큰 — 남의 동시 로드를 기다려 받았으면 그 뒤 재판정 토큰으로 바뀐다.
      GuardedSqlExecutor.AnalyticsJudgment delivered = judged.judgment();
      QueryCacheKey key = new QueryCacheKey(savedQueryId, sqlText);
      AnalyticsQueryResponse result;
      if (firstLimit != null) {
        // 빨리 끝내기(WD-676): 이 요청에서 이미 429 를 한 번 받았으면 남은 미스는 허가를 다시 기다리지 않는다 — 기다리면 최악의 경우 미스 수 ×
        // wait-ms 가 걸린다. 캐시 히트는 그대로 쓴다.
        result = queryResultCache.getIfPresent(key);
        if (result == null) {
          markLimited(savedQueryId, firstLimit.getMessage(), resultByQuery, exportByQuery);
          continue;
        }
      } else if ((result = queryResultCache.getIfPresent(key)) == null) {
        // 진짜 히트(위 getIfPresent)는 기다림 없이 나가므로 방금 한 판정으로 충분하다. 미스만 로더(허가 대기)나 남의 동시 로드 대기를 거친다.
        try {
          result =
              queryResultCache.get(
                  key,
                  k ->
                      interactiveQueryGate.runGated(
                          pipelineDataSchema,
                          readOnlyTx,
                          userId,
                          () -> {
                            GuardedSqlExecutor.AnalyticsJudgment fresh =
                                viewer.adopt(
                                    permitWaitRejudger.afterPermit(userId, sqlText, judged),
                                    judged);
                            if (fresh.denied()) {
                              throw new RejudgedDenied();
                            }
                            executedHere[0] = fresh;
                            return chartService.executeJudged(fresh);
                          }));
        } catch (RejudgedDenied e) {
          // 허가를 기다리는 동안 등급이 바뀌어 재판정이 거부 — 앞 판정 거부와 같은 위젯 denied 로 바꾸고 실행하지 않는다. 예외로 끝난 로드라 공유 캐시에
          // 남지 않는다(값으로 돌려주면 다른 조회자에게 이 조회자의 거부가 캐시로 퍼진다). 같은 키를 기다리던 다른 조회자는 값이 없으므로 자기 로더를 다시
          // 돌려 자기 허가·자기 자격으로 재판정한다 — 이 조회자의 거부를 함께 받지 않는다.
          deniedQueries.add(savedQueryId);
          continue;
        } catch (CodedApiException e) {
          // 동시 실행 상한만 위젯 오류로 바꾼다 — 그 밖의 구조화 예외(403 등)는 그대로 올라간다. 로더가 예외로 끝났으므로 캐시에는 남지 않는다.
          if (!AnalyticsQueryConcurrencyGate.LIMIT_CODE.equals(e.code())) {
            throw e;
          }
          // 429 는 허가를 wait-ms 동안 실제로 기다린 끝일 수 있다(WD-689) — 그동안 등급이 바뀌었을 수 있는데 재판정 없이 끝나 자격을 다시 읽지
          // 않으면
          // 뒤 캐시 히트가 옛 자격으로 판정되고 앞에서 통과한 위젯도 마지막 재판정을 건너뛴다. 그래서 자격을 한 번 다시 읽어 세대를 올린다. 이 catch 는
          // 첫 429 에서만 온다(그 뒤 미스는 위 빨리 끝내기 분기로 허가를 다시 기다리지 않는다) — 요청당 최대 한 번. Tibero 는 게이트가 허가를 걸지
          // 않아
          // 여기 오지 않는다. 다시 읽기가 실패하면 데이터를 내보내지 않도록 원래 429 로 요청 전체를 끝낸다(500 이 아니라 재시도 의미 유지).
          try {
            viewer.refresh(clearanceResolver.resolve(userId));
          } catch (RuntimeException rereadFailure) {
            e.addSuppressed(rereadFailure);
            throw e;
          }
          firstLimit = e;
          markLimited(savedQueryId, e.getMessage(), resultByQuery, exportByQuery);
          continue;
        }
        if (executedHere[0] != null) {
          delivered = executedHere[0];
        } else {
          // 같은 키를 먼저 로드하던 다른 조회자의 결과를 (그 허가 대기·실행 시간만큼) 기다려 받았다 — 기다리는 동안 이 조회자의 등급이 바뀌었을 수 있어
          // 넘기기 전에 새 자격으로 다시 판정한다(WD-684). Tibero 도 남의 로드(db-executor 응답)를 기다릴 수 있어 건너뛰지 않는다.
          delivered = viewer.refresh(permitWaitRejudger.fresh(userId, sqlText));
          if (delivered.denied()) {
            deniedQueries.add(savedQueryId);
            continue;
          }
        }
      }
      resultByQuery.put(savedQueryId, result);
      passed.put(
          savedQueryId, new Passed(sqlText, delivered, viewer.generation, executedHere[0] != null));
    }
    rejudgeStaleAndRecord(passed, viewer, resultByQuery, deniedQueries, exportByQuery);
    // 실제 결과가 하나도 없고 상한에만 걸렸으면 지금처럼 429 — 거부(마지막 재판정에서 거부로 바뀐 위젯 포함)·빈 SQL 위젯은 실제 결과로 치지 않는다.
    if (firstLimit != null && passed.isEmpty()) {
      throw firstLimit;
    }
    return new DashboardExecution(load, resultByQuery, deniedQueries, exportByQuery);
  }

  /**
   * 마지막 재판정(WD-689)과 전달 감사 — 응답을 만들기 직전, 통과한 위젯 가운데 그 뒤에 자격을 다시 읽은(다른 위젯이 허가·동시 로드를 기다린) 위젯을 최신
   * 자격으로 다시 판정한다.
   *
   * <p><b>왜.</b> 응답은 모든 위젯 처리가 끝난 뒤 한 번에 나간다. 앞에서 통과한 위젯(특히 허가 없이 나가는 캐시 히트)은 뒤 위젯이 허가를 기다리는 동안 등급이
   * 낮아지거나 데이터셋 등급이 올라가도 옛 판정으로 응답에 실린다. 자격 값이 같아도 데이터셋 등급은 바뀌었을 수 있어 「다시 읽었는지」(세대)로 정한다. 기다림이 없던
   * 요청은 세대가 0 그대로라 판정·DB 읽기를 더 하지 않는다.
   *
   * <p>새로 거부된 위젯은 다른 거부와 같은 모양(denied, 행·내보내기 없음)이 된다. 공유 캐시는 건드리지 않는다(캐시 값은 조회자와 무관한 판정 통과 결과다).
   * 전달 감사는 이 재판정 뒤에 최종 토큰으로 남겨, 거부로 바뀐 위젯에 전달 기록이 남지 않는다. 이 요청에서 직접 실행한 위젯은 실행 지점이 이미 감사 접근을 남겼다 —
   * 실제로 실행했으므로 그 기록은 사실이고, 결과를 넘기지 않을 뿐이다.
   */
  private void rejudgeStaleAndRecord(
      Map<Long, Passed> passed,
      ViewerClearance viewer,
      Map<Long, AnalyticsQueryResponse> resultByQuery,
      java.util.Set<Long> deniedQueries,
      Map<Long, Boolean> exportByQuery) {
    for (java.util.Iterator<Map.Entry<Long, Passed>> it = passed.entrySet().iterator();
        it.hasNext(); ) {
      Map.Entry<Long, Passed> e = it.next();
      Long savedQueryId = e.getKey();
      Passed p = e.getValue();
      GuardedSqlExecutor.AnalyticsJudgment token = p.token();
      if (p.generation() != viewer.generation) {
        // 최신 자격은 이미 기다림 뒤에 새로 읽은 것이다 — 다시 읽지 않고 판정만 한다.
        token = chartService.judge(viewer.clearance, p.sqlText());
        if (token.denied()) {
          deniedQueries.add(savedQueryId);
          resultByQuery.remove(savedQueryId);
          it.remove();
          continue;
        }
      }
      // 내보내기 플래그는 최종 토큰 기준이다(직접 실행했으면 실행한 재판정 토큰).
      exportByQuery.put(savedQueryId, token.exportAllowedFor());
      if (!p.executedHere() && resultByQuery.get(savedQueryId).error() == null) {
        guardedSqlExecutor.recordDelivered(token);
      }
    }
  }

  /** 응답에 실릴 위젯 결과의 넘길 토큰·판정 SQL·판정 자격 세대·이 요청에서 직접 실행했는지(WD-689 마지막 재판정용). */
  private record Passed(
      String sqlText,
      GuardedSqlExecutor.AnalyticsJudgment token,
      int generation,
      boolean executedHere) {}

  /**
   * 요청 안 조회자 자격 칸(WD-684·WD-689) — 허가·동시 로드를 기다린 뒤 새로 읽은 자격으로 갈아 끼우고, 갈아 끼울 때마다 세대를 올린다. 세대로 「이 위젯을
   * 판정한 뒤 자격을 다시 읽었는지」를 가려 마지막 재판정 대상을 고른다. 한 요청 스레드 안에서만 쓴다(Caffeine 로더는 호출 스레드에서 돈다).
   */
  private static final class ViewerClearance {
    private Clearance clearance;
    private int generation;

    ViewerClearance(Clearance initial) {
      this.clearance = initial;
    }

    /**
     * 허가 뒤 재판정 결과를 받아들인다 — {@code rejudged} 가 앞 판정({@code prior}) 그대로면(Tibero 허가 경로: 기다림 없음) 자격을
     * 바꾸지 않고, 새로 읽은 판정이면 {@link #refresh}. 판정 토큰을 돌려준다.
     */
    GuardedSqlExecutor.AnalyticsJudgment adopt(
        PermitWaitRejudger.Judged rejudged, PermitWaitRejudger.Judged prior) {
      return rejudged == prior ? rejudged.judgment() : refresh(rejudged);
    }

    /** 새로 읽은 자격의 판정으로 칸을 갈아 끼우고 세대를 올린다. 판정 토큰을 돌려준다. */
    GuardedSqlExecutor.AnalyticsJudgment refresh(PermitWaitRejudger.Judged fresh) {
      refresh(fresh.clearance());
      return fresh.judgment();
    }

    /** 새로 읽은 자격으로 칸을 갈아 끼우고 세대를 올린다 — 판정 없이 기다림만 끝난 경우(허가 대기 429, WD-689). */
    void refresh(Clearance fresh) {
      clearance = fresh;
      generation++;
    }
  }

  /**
   * 캐시 미스 로더의 재판정이 거부일 때 로더를 끝내는 표시 예외 — Caffeine 은 런타임 예외를 감싸지 않고 그대로 올리며 캐시에 남기지 않는다. 흐름 제어용이라 스택
   * 추적을 만들지 않는다.
   */
  private static final class RejudgedDenied extends RuntimeException {
    RejudgedDenied() {
      super(null, null, false, false);
    }
  }

  /** 3단계: 위젯마다 차트를 조회(RLS — 트랜잭션 안에서 불러야 한다)해 응답을 조립한다. */
  private DashboardDataResponse assembleDashboard(DashboardExecution exec, Long userId) {
    DashboardLoad load = exec.load();
    // 4. Build widget data list
    List<DashboardDataResponse.WidgetData> widgetDataList = new ArrayList<>();
    for (DashboardResponse.DashboardWidgetResponse widget : load.widgets()) {
      Long savedQueryId = load.chartIdToSavedQueryId().get(widget.chartId());
      // chartId 별로 한 번만 조회하여 불필요한 중복 DB 쿼리 방지 (이슈 #148)
      ChartResponse chartResponse =
          chartService.getByIdOptional(widget.chartId(), userId).orElse(null);
      if (chartResponse == null) {
        continue;
      }
      ChartDataResponse chartData;
      if (savedQueryId != null && exec.deniedQueries().contains(savedQueryId)) {
        // 위반 위젯 — 빈 결과 + denied. 거부 코드·원본 데이터셋 이름은 싣지 않는다(스펙 §2.5).
        chartData = ChartService.deniedData(chartResponse);
      } else {
        AnalyticsQueryResponse queryResult =
            savedQueryId != null ? exec.resultByQuery().get(savedQueryId) : null;
        chartData =
            new ChartDataResponse(
                chartResponse,
                queryResult != null ? queryResult : emptyQueryResponse(),
                false,
                savedQueryId != null && exec.exportByQuery().getOrDefault(savedQueryId, false));
      }
      widgetDataList.add(new DashboardDataResponse.WidgetData(widget.id(), chartData));
    }

    return new DashboardDataResponse(load.dashboard(), widgetDataList);
  }

  @Transactional
  public DashboardResponse addWidget(Long dashboardId, AddWidgetRequest req, Long userId) {
    // 대시보드 행을 먼저 잠가 같은 대시보드의 위젯 추가를 직렬화한다(WD-202). 잠금 없이 동시 요청 12건이 같은 개수(18)를 보고 모두 통과해
    // 위젯이 29개까지 쌓였다. 잠금은 이 트랜잭션이 끝날 때 풀리므로 뒤 요청은 앞 요청의 삽입을 본 뒤 개수·중복을 판정한다.
    if (!dashboardRepository.lockByIdForOwner(dashboardId, userId)) {
      throw new DashboardNotFoundException();
    }

    // Verify dashboard ownership (공유 여부는 잠금 뒤에 읽어 최신 값을 쓴다)
    DashboardResponse dashboard =
        dashboardRepository
            .findByIdForOwner(dashboardId, userId)
            .orElseThrow(() -> new DashboardNotFoundException());

    // Verify chart access
    chartService
        .getByIdOptional(req.chartId(), userId)
        .orElseThrow(() -> new ChartNotFoundException());

    // 같은 차트는 한 대시보드에 한 번만(WD-202). 예전에는 웹 편집 화면만 막아 AI 도구·API·차트 편집기의 「대시보드에 추가」로는 중복이 쌓였다.
    // 이미 쌓인 중복은 건드리지 않는다(DB 유일 제약 없음) — 새로 넣는 것만 거부한다. 409 문구는 웹 토스트·AI 도구 결과로 그대로 나간다.
    if (widgetRepository.existsByDashboardIdAndChartId(dashboardId, req.chartId())) {
      throw new IllegalStateException("이미 대시보드에 추가된 차트입니다");
    }

    // Check widget limit — 문구는 화면 토스트로 그대로 나가므로 한국어(WD-196)
    int currentCount = widgetRepository.countByDashboardId(dashboardId);
    if (currentCount >= MAX_WIDGETS_PER_DASHBOARD) {
      throw new IllegalStateException(
          "대시보드에는 위젯을 최대 " + MAX_WIDGETS_PER_DASHBOARD + "개까지 넣을 수 있습니다");
    }

    widgetRepository.insert(dashboardId, req);

    // 이미 공유된 대시보드에 위젯을 넣으면 그 차트·쿼리 중 요청자 본인 것을 공유한다(WD-195) — 대시보드 공유 시와 같은 규칙(WD-194).
    // 예전에는 update() 에만 있어, 공유 대시보드에 비공개 차트를 넣으면 다른 사람 화면에서 그 위젯만 깨졌고 주인은 설정 창을 한 번 더
    // 저장해야 했다. 남의 차트는 여기서도 공유로 바꾸지 않는다 — 남이 공유한 차트만 위젯으로 넣을 수 있어 추가 시점에는 이미 공유 상태다.
    if (dashboard.isShared()) {
      shareOwnedWidgetResources(dashboardId, dashboard.name(), userId);
    }
    return getById(dashboardId, userId);
  }

  /** 위젯 배치 편집 충돌 안내 문구(WD-2001). */
  private static final String WIDGET_EDIT_CONFLICT_MESSAGE =
      "이 위젯의 배치는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  // 위젯 단건 수정은 위치·크기만 바꾼다(UpdateWidgetRequest 에 chartId 가 없다) — 차트가 바뀌지 않으므로 공유 처리가 필요 없다(WD-195).
  @Transactional
  public DashboardResponse updateWidget(
      Long dashboardId, Long widgetId, UpdateWidgetRequest req, Long userId) {
    dashboardRepository
        .findByIdForOwner(dashboardId, userId)
        .orElseThrow(() -> new DashboardNotFoundException());
    // 소유자 확인(404) 뒤에 비교해야 남의 대시보드가 409 로 드러나지 않는다.
    lockForWidgetLayout(dashboardId);

    DashboardResponse.DashboardWidgetResponse widget =
        widgetRepository.findById(widgetId, dashboardId).orElseThrow(WidgetNotFoundException::new);
    requireUnchangedSinceEditStart(widget, req);

    widgetRepository.update(widgetId, req);
    return getById(dashboardId, userId);
  }

  /**
   * 위젯 배치를 쓰기 전에 대시보드 행을 잠근다(WD-2001) — 단건 수정의 기준 비교와 쓰기 사이에 다른 저장이 끼지 않게 한다. 기준을 비교하지 않는 덮어쓰기·일괄
   * 저장도 잠가야 남의 비교~쓰기 사이에 끼지 않는다.
   */
  private void lockForWidgetLayout(Long dashboardId) {
    dashboardRepository
        .lockUpdatedAtById(dashboardId)
        .orElseThrow(() -> new DashboardNotFoundException());
  }

  /**
   * 기준 배치 확인(WD-2001) — 현재 배치가 기준과 다르고, 이번 저장이 그 값을 실제로 바꿀 때만 편집 충돌이다. 다른 곳과 같은 값으로 바꾼 것은 잃는 것이
   * 없으므로 통과한다.
   */
  private static void requireUnchangedSinceEditStart(
      DashboardResponse.DashboardWidgetResponse widget, UpdateWidgetRequest req) {
    if (req.expected() == null) {
      return;
    }
    var current =
        new UpdateWidgetRequest.ExpectedLayout(
            widget.positionX(), widget.positionY(), widget.width(), widget.height());
    // 요청대로 저장한 결과 — null 인 칸은 바꾸지 않으므로 현재 값이다.
    var saved =
        new UpdateWidgetRequest.ExpectedLayout(
            Objects.requireNonNullElse(req.positionX(), current.positionX()),
            Objects.requireNonNullElse(req.positionY(), current.positionY()),
            Objects.requireNonNullElse(req.width(), current.width()),
            Objects.requireNonNullElse(req.height(), current.height()));
    if (!current.equals(req.expected()) && !current.equals(saved)) {
      throw new EditConflictException(WIDGET_EDIT_CONFLICT_MESSAGE);
    }
  }

  @Transactional
  public void removeWidget(Long dashboardId, Long widgetId, Long userId) {
    dashboardRepository
        .findByIdForOwner(dashboardId, userId)
        .orElseThrow(() -> new DashboardNotFoundException());

    boolean deleted = widgetRepository.deleteById(widgetId, dashboardId);
    // WD-367: 다른 탭·사용자가 먼저 지운 위젯은 404 로 답한다 — 웹은 서버 목록을 다시 읽어 화면에서도 뺀다
    if (!deleted) {
      throw new WidgetNotFoundException();
    }
  }

  /**
   * 위젯 배치(좌표·크기)를 일괄 저장한다.
   *
   * <p>WD-193: 예전에는 경로 대시보드의 소유만 확인하고 본문의 위젯 id 는 대시보드 소속을 보지 않아, 같은 워크스페이스의 다른 사람 대시보드 위젯을 옮기거나
   * 크기를 바꿀 수 있었다. 이제 쓰기 전에 요청한 위젯 id 가 모두 이 대시보드 소속인지 먼저 확인하고, 하나라도 아니면 아무것도 쓰지 않고 전체를 거절한다(일부만
   * 반영하지 않는다).
   *
   * <p>거절은 400(IllegalArgumentException)이다. 없는 위젯 id 와 남의 대시보드 위젯 id 는 같은 문구로 응답해, 다른 대시보드에 그 위젯이
   * 있는지 드러내지 않는다. 단건 수정·삭제({@code /widgets/{wId}})는 WD-367 부터 404(WidgetNotFoundException)로 답하지만,
   * 일괄 저장은 여러 위젯 중 일부가 잘못된 요청이라 400 을 유지한다(웹 편집 화면은 「완료」 때 단건 수정만 쓴다).
   */
  @Transactional
  public void updateWidgetLayout(Long dashboardId, UpdateWidgetLayoutRequest req, Long userId) {
    dashboardRepository
        .findByIdForOwner(dashboardId, userId)
        .orElseThrow(() -> new DashboardNotFoundException());

    List<UpdateWidgetLayoutRequest.WidgetPosition> positions = req.widgets();
    // 빈 목록은 바꿀 것이 없으므로 그대로 성공 처리한다(컨트롤러 검증이 null 은 이미 400 으로 걸렀다).
    if (positions == null || positions.isEmpty()) {
      return;
    }

    lockForWidgetLayout(dashboardId);

    // 요청 위젯 id 중 이 대시보드 소속이 아닌 것을 쓰기 전에 모두 찾는다 — 먼저 검사하므로 거절 시 어떤 행도 바뀌지 않는다.
    Set<Long> requestedIds = new LinkedHashSet<>();
    positions.forEach(p -> requestedIds.add(p.widgetId()));
    Set<Long> ownedIds = widgetRepository.findIdsInDashboard(dashboardId, requestedIds);
    List<Long> foreignIds = requestedIds.stream().filter(id -> !ownedIds.contains(id)).toList();
    if (!foreignIds.isEmpty()) {
      throw new IllegalArgumentException("이 대시보드에 없는 위젯이 포함되어 있습니다: " + foreignIds);
    }

    widgetRepository.batchUpdateLayout(dashboardId, positions);
  }

  private static AnalyticsQueryResponse emptyQueryResponse() {
    return emptyQueryResponse(null);
  }

  /** 빈 결과 — {@code error} 가 있으면 그 위젯만 오류로 보인다(상한 문구는 받은 예외 그대로, WD-676). */
  private static AnalyticsQueryResponse emptyQueryResponse(String error) {
    return new AnalyticsQueryResponse("SELECT", List.of(), List.of(), 0, 0L, 0, false, error);
  }

  /** 상한에 걸린 쿼리를 오류 결과로 표시하고 내보내기를 막는다(결과가 없으니 내려받을 것도 없다). */
  private static void markLimited(
      Long savedQueryId,
      String message,
      Map<Long, AnalyticsQueryResponse> resultByQuery,
      Map<Long, Boolean> exportByQuery) {
    resultByQuery.put(savedQueryId, emptyQueryResponse(message));
    exportByQuery.put(savedQueryId, false);
  }
}
