package com.smartfirehub.pipeline.service.executor;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.storage.mysql.MysqlDataTableStore;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.dto.AiClassifyConfig;
import com.smartfirehub.pipeline.dto.AiClassifyConfig.OutputColumn;
import com.smartfirehub.pipeline.dto.PipelineStepResponse;
import com.smartfirehub.pipeline.repository.AiInferenceCacheRepository;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * MySQL 테넌트의 AI 분류 REPLACE(WD-1516) — 실제 MySQL 저장소로 끝까지 돈다. 임시 테이블이 스테이징({@code stg_<24hex>},
 * 소문자)이므로 실행기는 임시 테이블 전용 창구({@code insertTempBatch})로 쓰고 {@code swapTable} 이 같은 표에 {@code DELETE} +
 * {@code INSERT … SELECT} 로 옮긴다. 옛 구현(원본 모양 {@code rtmp_…} + RENAME 맞바꿈)은 표가 새로 만들어졌다. AI
 * 에이전트·캐시·실행 이력만 목이고 저장소·데이터 서비스는 진짜다. Docker 가 없으면 클래스째 건너뛴다.
 */
class AiClassifyExecutorMysqlTest extends MysqlTenantIntegrationTestBase {

  @Autowired private DataTableService dataTableService;
  @Autowired private DataTableRowService dataTableRowService;
  @Autowired private MysqlDataTableStore tableStore;

  private final List<String> created = new ArrayList<>();
  private AiAgentClient aiAgentClient;
  private DatasetRepository datasetRepository;
  private AiClassifyExecutor executor;

  @BeforeEach
  void setUp() {
    TenantContext.set(env.tenantId);
    aiAgentClient = mock(AiAgentClient.class);
    datasetRepository = mock(DatasetRepository.class);
    AiClassifyTargetResolver targetResolver = mock(AiClassifyTargetResolver.class);
    when(targetResolver.resolve()).thenReturn(new AiClassifyTarget.UseChat());
    DatasetColumnRepository datasetColumnRepository = mock(DatasetColumnRepository.class);
    when(datasetColumnRepository.findByDatasetId(anyLong()))
        .thenReturn(
            List.of(
                new DatasetColumnResponse(
                    1L, "text", "text", "TEXT", null, true, false, null, 0, false)));
    executor =
        new AiClassifyExecutor(
            aiAgentClient,
            dataTableRowService,
            dataTableService,
            datasetRepository,
            JsonMapper.builderWithJackson2Defaults().build(),
            mock(AiInferenceCacheRepository.class),
            new TransactionTemplate(
                mock(org.springframework.transaction.PlatformTransactionManager.class)),
            mock(PipelineExecutionRepository.class),
            targetResolver,
            datasetColumnRepository,
            com.smartfirehub.support.PassThroughWriteLock.create());
  }

  @AfterEach
  void dropTables() {
    for (String t : created) {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
    }
    created.clear();
  }

  private String newTable(DatasetColumnRequest... columns) {
    String t = "ai_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    created.add(t);
    tableStore.createTable(t, List.of(columns));
    return t;
  }

  private PipelineStepResponse replaceStep() {
    AiClassifyConfig config =
        new AiClassifyConfig(
            "Classify rows",
            List.of(new OutputColumn("category", "TEXT")),
            List.of("id", "text"),
            20,
            "CONTINUE");
    @SuppressWarnings("unchecked")
    Map<String, Object> aiConfig =
        JsonMapper.builderWithJackson2Defaults().build().convertValue(config, Map.class);
    return new PipelineStepResponse(
        10L,
        "AI Step",
        "desc",
        "AI_CLASSIFY",
        null,
        200L,
        "ignored",
        List.of(1L),
        List.of(),
        1,
        "REPLACE",
        null,
        aiConfig,
        null,
        null);
  }

  @Test
  void replace_mysql_writesViaStgAndSwap() {
    String source = newTable(col("text", "TEXT"));
    String output = newTable(col("source_id", "BIGINT"), col("category", "TEXT"));
    env.dba("INSERT INTO " + env.qualified(source) + " (`text`) VALUES ('world')");
    env.dba(
        "INSERT INTO " + env.qualified(output) + " (`source_id`, `category`) VALUES (99, 'old')");
    String outputId = env.tableId(output);
    String sourceRowId = env.dbaQuery("SELECT `id` FROM " + env.qualified(source)).get(0);
    when(datasetRepository.findTableNameById(200L)).thenReturn(Optional.of(output));
    when(datasetRepository.findTableNameById(1L)).thenReturn(Optional.of(source));
    when(aiAgentClient.classify(any(), any(), eq(1L)))
        .thenReturn(
            new AiAgentClient.ClassifyResponse(
                List.of(
                    new AiAgentClient.ClassifyRowResult(
                        Map.of("source_id", Long.parseLong(sourceRowId), "category", "A"))),
                1,
                "m"));

    AiClassifyExecutor.ExecutionResult result = executor.execute(replaceStep(), 100L, 1L);

    assertThat(result.outputRows()).isEqualTo(1);
    // 같은 표에서 옛 행이 사라지고 분류 결과가 들어갔다 — 표 식별자는 그대로(RENAME 맞바꿈이 아니다).
    assertThat(env.tableId(output)).isNotNull().isEqualTo(outputId);
    assertThat(
            env.dbaQuery(
                "SELECT CONCAT(`source_id`, ':', `category`) FROM " + env.qualified(output)))
        .containsExactly(sourceRowId + ":A");
    // 스테이징(stg_…)과 옛 rtmp_ 임시 테이블이 남지 않는다.
    assertThat(
            env.dbaQuery(
                "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND"
                    + " (TABLE_NAME LIKE 'stg\\_%' OR TABLE_NAME LIKE 'rtmp\\_%')",
                env.schema))
        .isEmpty();
  }
}
