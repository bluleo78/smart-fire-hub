package com.smartfirehub.support;

import com.smartfirehub.admin.embedding.EmbeddingAdminController;
import com.smartfirehub.admin.embedding.EmbeddingStatusService;
import com.smartfirehub.ai.controller.AiController;
import com.smartfirehub.ai.service.AiAgentProxyService;
import com.smartfirehub.ai.service.AiSessionService;
import com.smartfirehub.analytics.controller.AnalyticsDashboardController;
import com.smartfirehub.analytics.controller.ChartController;
import com.smartfirehub.analytics.controller.SavedQueryController;
import com.smartfirehub.analytics.service.AnalyticsDashboardService;
import com.smartfirehub.analytics.service.AnalyticsQueryExecutionService;
import com.smartfirehub.analytics.service.AnalyticsQueryRunRegistry;
import com.smartfirehub.analytics.service.ChartService;
import com.smartfirehub.analytics.service.QueryResultExportService;
import com.smartfirehub.analytics.service.SavedQueryService;
import com.smartfirehub.apiconnection.controller.ApiConnectionController;
import com.smartfirehub.apiconnection.service.ApiConnectionService;
import com.smartfirehub.audit.controller.AuditLogController;
import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.auth.controller.AuthController;
import com.smartfirehub.auth.controller.RefreshTokenCookies;
import com.smartfirehub.auth.service.AuthService;
import com.smartfirehub.auth.service.LoginIpGate;
import com.smartfirehub.dashboard.controller.DashboardController;
import com.smartfirehub.dashboard.service.DashboardService;
import com.smartfirehub.dataimport.controller.DataExportController;
import com.smartfirehub.dataimport.controller.DataImportController;
import com.smartfirehub.dataimport.service.DataExportService;
import com.smartfirehub.dataimport.service.DataImportService;
import com.smartfirehub.dataset.controller.DatasetCategoryController;
import com.smartfirehub.dataset.controller.DatasetController;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.rowsearch.RowSearchBackendGuard;
import com.smartfirehub.dataset.rowsearch.RowSearchController;
import com.smartfirehub.dataset.rowsearch.RowSearchService;
import com.smartfirehub.dataset.rowsearch.SearchIndexSettingsService;
import com.smartfirehub.dataset.search.DatasetEmbeddingBackfillService;
import com.smartfirehub.dataset.search.DatasetSearchService;
import com.smartfirehub.dataset.service.ApiImportService;
import com.smartfirehub.dataset.service.DatasetCategoryService;
import com.smartfirehub.dataset.service.DatasetDataService;
import com.smartfirehub.dataset.service.DatasetFavoriteService;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.service.DatasetTagService;
import com.smartfirehub.dataset.storage.DataStoreCapabilitiesController;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.document.controller.DocumentChunkController;
import com.smartfirehub.document.controller.DocumentController;
import com.smartfirehub.document.controller.DocumentSearchController;
import com.smartfirehub.document.repository.DocumentChunkRepository;
import com.smartfirehub.document.repository.DocumentFileRepository;
import com.smartfirehub.document.service.DocumentIngestionService;
import com.smartfirehub.document.service.DocumentSearchService;
import com.smartfirehub.embedding.EmbeddingProviderFactory;
import com.smartfirehub.embedding.config.EmbeddingSettingsController;
import com.smartfirehub.embedding.config.EmbeddingSettingsService;
import com.smartfirehub.embedding.reembed.TenantReembedJob;
import com.smartfirehub.file.controller.FileUploadController;
import com.smartfirehub.file.service.FileUploadService;
import com.smartfirehub.global.config.SecurityConfig;
import com.smartfirehub.global.exception.GlobalExceptionHandler;
import com.smartfirehub.global.security.JwtAuthenticationFilter;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.util.ClientIpExtractor;
import com.smartfirehub.graphingest.controller.GraphIngestController;
import com.smartfirehub.graphingest.repository.GraphIngestRepository;
import com.smartfirehub.graphingest.service.GraphIngestService;
import com.smartfirehub.graphreview.controller.ReviewItemController;
import com.smartfirehub.graphreview.service.ReviewItemService;
import com.smartfirehub.job.controller.AsyncJobController;
import com.smartfirehub.job.repository.AsyncJobRepository;
import com.smartfirehub.job.service.AsyncJobService;
import com.smartfirehub.mapping.controller.MappingController;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.service.MappingReferenceService;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.notification.admin.NotificationAdminController;
import com.smartfirehub.notification.auth.OAuthStateService;
import com.smartfirehub.notification.auth.SlackLinkService;
import com.smartfirehub.notification.auth.SlackOAuthService;
import com.smartfirehub.notification.auth.controller.SlackOAuthController;
import com.smartfirehub.notification.controller.NotificationController;
import com.smartfirehub.notification.repository.NotificationOutboxRepository;
import com.smartfirehub.notification.service.SseEmitterRegistry;
import com.smartfirehub.notification.settings.ChannelSettingsController;
import com.smartfirehub.notification.settings.ChannelSettingsService;
import com.smartfirehub.ontology.binding.DatasetOntologyController;
import com.smartfirehub.ontology.binding.DatasetOntologyService;
import com.smartfirehub.ontology.controller.OntologyController;
import com.smartfirehub.ontology.element.OntologyElementController;
import com.smartfirehub.ontology.element.OntologyElementService;
import com.smartfirehub.ontology.graphread.GraphReadGate;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.permission.controller.PermissionController;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.pipeline.controller.PipelineController;
import com.smartfirehub.pipeline.controller.TriggerController;
import com.smartfirehub.pipeline.controller.TriggerCronPreviewController;
import com.smartfirehub.pipeline.service.ApiCallPreviewService;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.pipeline.service.TriggerService;
import com.smartfirehub.platform.repository.PlatformRoleRepository;
import com.smartfirehub.proactive.controller.ProactiveJobController;
import com.smartfirehub.proactive.controller.ProactiveMessageController;
import com.smartfirehub.proactive.controller.ProactiveReportController;
import com.smartfirehub.proactive.controller.ReportTemplateController;
import com.smartfirehub.proactive.repository.ProactiveMessageRepository;
import com.smartfirehub.proactive.service.PdfExportService;
import com.smartfirehub.proactive.service.ProactiveJobService;
import com.smartfirehub.proactive.service.ReportTemplateGenerationService;
import com.smartfirehub.proactive.service.ReportTemplateService;
import com.smartfirehub.role.controller.RoleController;
import com.smartfirehub.role.service.RoleService;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import com.smartfirehub.securitylevel.ai.AiHostingResolver;
import com.smartfirehub.securitylevel.ai.HostingChangeAuditor;
import com.smartfirehub.securitylevel.ai.HostingDeclarationPolicy;
import com.smartfirehub.securitylevel.service.SecurityAuditRecorder;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import com.smartfirehub.settings.controller.AiClassifyCredentialController;
import com.smartfirehub.settings.controller.AiCredentialController;
import com.smartfirehub.settings.controller.OpencodePutValidator;
import com.smartfirehub.settings.controller.SettingsController;
import com.smartfirehub.settings.service.AiCredentialService;
import com.smartfirehub.settings.service.OpencodeProbeService;
import com.smartfirehub.settings.service.SettingsService;
import com.smartfirehub.tenant.repository.MembershipRepository;
import com.smartfirehub.user.controller.UserController;
import com.smartfirehub.user.repository.UserRepository;
import com.smartfirehub.user.service.UserService;
import com.smartfirehub.vectorstore.pg.PgVectorStoreFeatures;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 컨트롤러 {@code @WebMvcTest} 슬라이스 시험의 공통 기반(WD-1428).
 *
 * <p>무엇을: 컨트롤러 시험이 쓰는 컨트롤러 전체·보안 설정·협력 빈 목을 한 벌로 선언한다. 하위 클래스는 {@code extends} 만 하고 필요한 목을
 * {@code @Autowired} 로 받아 {@code when(...)} 으로 stub 한다.
 *
 * <p>왜: 시험 클래스마다 {@code @WebMvcTest}·{@code @MockitoBean} 조합이 달라 Spring 컨텍스트 캐시 키가 갈려, 컨트롤러 시험 50여
 * 개가 각자 컨텍스트를 새로 띄웠다(평균 1.5초). 선언을 이 클래스 하나로 모으면 포크당 컨텍스트 1회로 줄어든다. 컨트롤러·목을 합집합으로 넣어도 시험이 호출하지 않는
 * 목은 영향이 없고, 목은 시험 메서드마다 자동 초기화된다.
 *
 * <p>주의: 하위 클래스에서 {@code @WebMvcTest}·{@code @Import}·{@code @MockitoBean}·{@code @MockitoSpyBean}
 * 을 다시 선언하면 컨텍스트가 다시 갈리니 금지한다. 같은 타입을 실제 빈으로 써야 하는 시험(예외)은 이 기반을 상속하지 않는다. {@code @Import} 의 실제 빈
 * 타입은 아래 목 타입과 겹치면 안 된다(목이 실제 빈을 가린다).
 */
@WebMvcTest(
    controllers = {
      AiClassifyCredentialController.class,
      AiController.class,
      AiCredentialController.class,
      AnalyticsDashboardController.class,
      ApiConnectionController.class,
      AsyncJobController.class,
      AuditLogController.class,
      AuthController.class,
      ChannelSettingsController.class,
      ChartController.class,
      DashboardController.class,
      DataExportController.class,
      DataImportController.class,
      DataStoreCapabilitiesController.class,
      DatasetCategoryController.class,
      DatasetController.class,
      DatasetOntologyController.class,
      DocumentChunkController.class,
      DocumentController.class,
      DocumentSearchController.class,
      EmbeddingAdminController.class,
      EmbeddingSettingsController.class,
      FileUploadController.class,
      GraphIngestController.class,
      MappingController.class,
      NotificationAdminController.class,
      NotificationController.class,
      OntologyController.class,
      OntologyElementController.class,
      PermissionController.class,
      PipelineController.class,
      ProactiveJobController.class,
      ProactiveMessageController.class,
      ProactiveReportController.class,
      ReportTemplateController.class,
      ReviewItemController.class,
      RoleController.class,
      RowSearchController.class,
      SavedQueryController.class,
      SettingsController.class,
      SlackOAuthController.class,
      TriggerController.class,
      TriggerCronPreviewController.class,
      UserController.class
    })
@Import({
  SecurityConfig.class,
  JwtAuthenticationFilter.class,
  GlobalExceptionHandler.class,
  RefreshTokenCookies.class,
  ClientIpExtractor.class,
  OpencodePutValidator.class,
  PgVectorStoreFeatures.class,
  OntologyService.class,
  DatasetOntologyService.class,
  GraphIngestService.class
})
public abstract class WebMvcSliceTestBase {

  /** 요청을 보내는 MockMvc — 하위가 자기 {@code @Autowired MockMvc} 를 둬도 같은 빈이다. */
  @Autowired protected MockMvc mockMvc;

  @MockitoBean protected DatasetAccessGuard datasetAccessGuard;

  @MockitoBean protected EmbeddingStatusService embeddingStatusService;

  @MockitoBean protected TenantReembedJob tenantReembedJob;

  @MockitoBean protected EmbeddingProviderFactory embeddingProviderFactory;

  @MockitoBean protected JwtTokenProvider jwtTokenProvider;

  @MockitoBean protected JwtProperties jwtProperties;

  @MockitoBean protected PermissionService permissionService;

  @MockitoBean protected AiSessionService aiSessionService;

  @MockitoBean protected AiAgentProxyService aiAgentProxyService;

  @MockitoBean protected AiCredentialService aiCredentialService;

  @MockitoBean protected AnalyticsDashboardService analyticsDashboardService;

  @MockitoBean protected ChartService chartService;

  @MockitoBean protected SavedQueryService savedQueryService;

  @MockitoBean protected AnalyticsQueryExecutionService analyticsQueryExecutionService;

  @MockitoBean protected GuardedSqlExecutor guardedSqlExecutor;

  @MockitoBean protected ClearanceResolver clearanceResolver;

  @MockitoBean protected QueryResultExportService queryResultExportService;

  @MockitoBean protected AiCallContext aiCallContext;

  @MockitoBean protected AnalyticsQueryRunRegistry analyticsQueryRunRegistry;

  @MockitoBean protected ApiConnectionService apiConnectionService;

  @MockitoBean protected AuditLogService auditLogService;

  @MockitoBean protected AuthService authService;

  @MockitoBean protected LoginIpGate loginIpGate;

  @MockitoBean protected DashboardService dashboardService;

  @MockitoBean protected DataExportService dataExportService;

  @MockitoBean protected AsyncJobService asyncJobService;

  @MockitoBean protected AsyncJobRepository asyncJobRepository;

  @MockitoBean protected UserRepository userRepository;

  @MockitoBean protected DataImportService dataImportService;

  @MockitoBean protected DatasetCategoryService datasetCategoryService;

  @MockitoBean protected SecurityAuditRecorder securityAuditRecorder;

  @MockitoBean protected DatasetService datasetService;

  @MockitoBean protected DatasetDataService datasetDataService;

  @MockitoBean protected DatasetFavoriteService datasetFavoriteService;

  @MockitoBean protected DatasetTagService datasetTagService;

  @MockitoBean protected ApiImportService apiImportService;

  @MockitoBean protected DatasetSearchService datasetSearchService;

  @MockitoBean protected DatasetEmbeddingBackfillService datasetEmbeddingBackfillService;

  @MockitoBean protected SearchIndexSettingsService searchIndexSettingsService;

  @MockitoBean protected RowSearchService rowSearchService;

  @MockitoBean protected RowSearchBackendGuard rowSearchBackendGuard;

  @MockitoBean protected DataStoreResolver dataStoreResolver;

  @MockitoBean protected DocumentChunkRepository documentChunkRepository;

  @MockitoBean protected DocumentIngestionService documentIngestionService;

  @MockitoBean protected DocumentFileRepository documentFileRepository;

  @MockitoBean protected DocumentSearchService documentSearchService;

  @MockitoBean protected EmbeddingSettingsService embeddingSettingsService;

  @MockitoBean protected FileUploadService fileUploadService;

  @MockitoBean protected GraphIngestRepository graphIngestRepository;

  @MockitoBean protected ReviewItemService reviewItemService;

  @MockitoBean protected MappingService mappingService;

  @MockitoBean protected NotificationOutboxRepository notificationOutboxRepository;

  @MockitoBean protected SlackOAuthService slackOAuthService;

  @MockitoBean protected SlackLinkService slackLinkService;

  @MockitoBean protected OAuthStateService oAuthStateService;

  @MockitoBean protected SseEmitterRegistry sseEmitterRegistry;

  @MockitoBean protected MembershipRepository membershipRepository;

  @MockitoBean protected ChannelSettingsService channelSettingsService;

  @MockitoBean protected OntologyRepository ontologyRepository;

  @MockitoBean protected GraphReadGate graphReadGate;

  @MockitoBean protected AiHostingResolver aiHostingResolver;

  @MockitoBean protected GraphOntologySourceRepository graphOntologySourceRepository;

  @MockitoBean protected DatasetOntologyRepository datasetOntologyRepository;

  @MockitoBean protected MappingRepository mappingRepository;

  @MockitoBean protected DatasetRepository datasetRepository;

  @MockitoBean protected OntologyElementService ontologyElementService;

  @MockitoBean protected MappingReferenceService mappingReferenceService;

  @MockitoBean protected ProactiveJobService proactiveJobService;

  @MockitoBean protected PdfExportService pdfExportService;

  @MockitoBean protected PipelineService pipelineService;

  @MockitoBean protected TriggerService triggerService;

  @MockitoBean protected ApiCallPreviewService apiCallPreviewService;

  @MockitoBean protected ProactiveMessageRepository proactiveMessageRepository;

  @MockitoBean protected ReportTemplateService reportTemplateService;

  @MockitoBean protected ReportTemplateGenerationService reportTemplateGenerationService;

  @MockitoBean protected RoleService roleService;

  @MockitoBean protected HostingDeclarationPolicy hostingDeclarationPolicy;

  @MockitoBean protected HostingChangeAuditor hostingChangeAuditor;

  @MockitoBean protected OpencodeProbeService opencodeProbeService;

  @MockitoBean protected SettingsService settingsService;

  @MockitoBean protected PlatformRoleRepository platformRoleRepository;

  @MockitoBean protected UserService userService;
}
