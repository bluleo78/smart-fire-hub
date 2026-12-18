package com.smartfirehub.pipeline.service;

import static com.smartfirehub.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doReturn;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.PipelineDetailResponse;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.service.step.MySqlStepDialect;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * MySQL 테넌트의 증분({@code {{last_run_at}}}) 스텝 저장 거부(WD-1516, 스펙 §5.9).
 *
 * <p>MySQL 은 진행 중 트랜잭션 시작 시각을 안전하게 읽을 방법이 없어 증분을 지원하지 않는다 — 저장이 통과하면 첫 실행에서야 실패하므로 저장에서 먼저 400 으로
 * 막는다. 저장 검증은 이 판정에 {@link PipelineDataSchema#backend()} 만 쓰므로 그 한 메서드만 MYSQL 로 바꾼다({@link
 * PipelineServiceReplaceSelfReadTiberoTest} 와 같은 방식).
 */
@Transactional
class PipelineServiceMysqlIncrementalTest extends IntegrationTestBase {

  @Autowired private PipelineService pipelineService;
  @Autowired private DatasetService datasetService;
  @Autowired private DSLContext dsl;

  /** 저장 검증이 보는 테넌트 백엔드 — 각 시험이 backend() 만 바꾼다(나머지는 실제 동작). */
  @Autowired private PipelineDataSchema pipelineDataSchema;

  private Long userId;
  private Long outputDatasetId;

  @BeforeEach
  void setUp() {
    userId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "wd1516_incr_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "WD-1516 Incr")
            .set(USER.EMAIL, "wd1516_incr@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // 보안 등급(S2): 저장 시 SQL 판정은 편집자 자격으로 한다 — ACTIVE 멤버십 + USER 역할이 있어야 기본 등급 데이터셋을 참조할 수 있다.
    TenantRlsTestSupport.insertActiveMembership(dsl, userId, DEFAULT_TEST_TENANT_ID);
    dsl.execute(
        "insert into user_role (user_id, role_id) select ?, id from role where name = 'USER'",
        userId);
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    outputDatasetId =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    "WD1516 Incr Out",
                    "wd1516_incr_out",
                    null,
                    null,
                    "TABLE",
                    "DERIVED",
                    columns,
                    null),
                userId)
            .id();
    datasetService.createDataset(
        new CreateDatasetRequest(
            "WD1516 Incr In", "wd1516_incr_in", null, null, "TABLE", "SOURCE", columns, null),
        userId);
    doReturn(DataStoreBackend.MYSQL).when(pipelineDataSchema).backend();
  }

  private PipelineDetailResponse save(String sql, String strategy) {
    return pipelineService.createPipeline(
        new CreatePipelineRequest(
            "WD1516 incr " + strategy + sql.hashCode(),
            "WD-1516",
            List.of(
                new PipelineStepRequest(
                    "incr", null, "SQL", sql, outputDatasetId, null, null, strategy))),
        userId);
  }

  /** MySQL 증분 스텝은 로드 전략과 무관하게 400 이고 문구는 방언의 거부 문구와 같다(러너 첫 실행 거부와 한 문구). */
  @Test
  void mysql_saveIncrementalStep_400_message() {
    String sql =
        "SELECT col1 FROM "
            + DataSchema.qualify("wd1516_incr_in")
            + " WHERE _updated_at >= {{last_run_at}}";

    assertThatThrownBy(() -> save(sql, "MERGE"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(MySqlStepDialect.INCREMENTAL_UNSUPPORTED);
    assertThatThrownBy(() -> save(sql, "APPEND"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(MySqlStepDialect.INCREMENTAL_UNSUPPORTED);
  }

  /** 공백이 든 표기({@code {{ last_run_at }}})도 같은 판정이다. */
  @Test
  void mysql_saveIncrementalStep_spacedPlaceholder_400() {
    String sql =
        "SELECT col1 FROM "
            + DataSchema.qualify("wd1516_incr_in")
            + " WHERE _updated_at >= {{ last_run_at }}";

    assertThatThrownBy(() -> save(sql, "APPEND"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(MySqlStepDialect.INCREMENTAL_UNSUPPORTED);
  }

  /** 증분이 아닌 MySQL 스텝은 막지 않는다 — 거부는 플레이스홀더가 있는 SQL 스텝에만 걸린다. */
  @Test
  void mysql_saveNonIncrementalStep_isSaved() {
    assertThat(save("SELECT col1 FROM " + DataSchema.qualify("wd1516_incr_in"), "APPEND").steps())
        .hasSize(1);
  }

  /** 다른 백엔드(PG)의 증분 저장은 그대로다 — 거부는 MySQL 에만 닿는다. */
  @Test
  void postgres_saveIncrementalStep_isStillSaved() {
    doReturn(DataStoreBackend.POSTGRESQL).when(pipelineDataSchema).backend();
    String sql =
        "SELECT col1 FROM "
            + DataSchema.qualify("wd1516_incr_in")
            + " WHERE _updated_at >= {{last_run_at}}";

    assertThat(save(sql, "APPEND").steps()).hasSize(1);
  }
}
