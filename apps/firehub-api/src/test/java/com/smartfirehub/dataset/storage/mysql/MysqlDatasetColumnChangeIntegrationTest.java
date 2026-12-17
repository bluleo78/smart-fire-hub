package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.dataset.dto.AddColumnRequest;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.dto.UpdateColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트의 필드 변경·삭제 시험(WD-1511 최종 리뷰 C1·I1) — 실제 Spring 컨텍스트와 Testcontainers MySQL 8.4 위에서 {@link
 * DatasetService} 의 필드 추가·수정·기본 키 변경과 TEMP 데이터셋 삭제가 끝까지 도는지 본다.
 *
 * <p><b>왜 있는가(C1).</b> 이 경로들은 같은 트랜잭션에서 행 수를 센 뒤 DDL 을 실행한다. 행 수를 트랜잭션에 묶인 커넥션에서 세면 MySQL 은 그 트랜잭션이
 * 끝날 때까지 테이블 메타데이터 잠금을 쥐고, 별도 DDL 커넥션의 ALTER 는 그 잠금을 기다리며 멈춘다(트랜잭션은 DDL 이 끝나야 끝난다). 회귀하면 멈추므로 각 시험에
 * 별도 스레드 시간 제한을 둬 실패로 끝나게 한다. 물리 확인은 DBA 접속으로 한다.
 *
 * <p><b>I1.</b> TEMP 데이터셋 삭제는 재생성 보관본 지우기({@code dropRebuildBackup})까지 간다 — MySQL 은 보관본을 만들지 않으므로
 * 500 없이 지워져야 한다. Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlDatasetColumnChangeIntegrationTest extends MysqlTenantIntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private MysqlDataTableStore tableStore;

  /** 데이터셋 생성자로 쓰는 시험 사용자(dataset.created_by 가 NOT NULL). */
  private Long userId;

  @BeforeAll
  void prepare() {
    userId = TenantRlsTestSupport.insertUser(dsl, "mysql-colchg-");
  }

  @Override
  protected void cleanUpFixtures() {
    deleteDatasetFixtures(userId);
  }

  /**
   * 시간 제한이 별도 스레드({@code SEPARATE_THREAD})에서 시험 본문을 돌리므로 테넌트 문맥(스레드 지역)은 {@code @BeforeEach} 가 아니라
   * 본문 첫 줄에서 건다.
   */
  private void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  /** 빈 SOURCE 데이터셋 하나를 만든다(컬럼 title TEXT, qty INTEGER NOT NULL). */
  private DatasetDetailResponse createDataset(String tableName) {
    return datasetService.createDataset(
        new CreateDatasetRequest(
            "이름 " + tableName,
            tableName,
            null,
            null,
            "TABLE",
            "SOURCE",
            List.of(
                col("title", "TEXT"),
                // 기본 키 지정 시험이 쓰는 열이라 NOT NULL 로 둔다(기본 키 필드는 NULL 을 허용하지 않는다).
                new DatasetColumnRequest("qty", "qty", "INTEGER", null, false, false, null, false)),
            null),
        userId);
  }

  private static Long columnId(DatasetDetailResponse dataset, String columnName) {
    return dataset.columns().stream()
        .filter(c -> c.columnName().equals(columnName))
        .map(DatasetColumnResponse::id)
        .findFirst()
        .orElseThrow();
  }

  @Test
  @Timeout(value = 60, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 필드_추가가_메타데이터_잠금에_멈추지_않고_끝난다() {
    useMysqlTenant();
    String table = "mysql_colchg_add";
    DatasetDetailResponse created = createDataset(table);

    datasetService.addColumn(
        created.id(), new AddColumnRequest("memo", "메모", "TEXT", null, true, false, null), userId);

    assertThat(env.columnType(table, "memo")).isEqualTo("longtext");
  }

  @Test
  @Timeout(value = 60, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 필드_이름과_타입_변경이_메타데이터_잠금에_멈추지_않고_끝난다() {
    useMysqlTenant();
    String table = "mysql_colchg_upd";
    DatasetDetailResponse created = createDataset(table);
    Long titleId = columnId(created, "title");

    datasetService.updateColumn(
        created.id(),
        titleId,
        new UpdateColumnRequest("headline", null, null, null, null, null, null, null),
        userId);
    datasetService.updateColumn(
        created.id(),
        titleId,
        new UpdateColumnRequest(null, null, "VARCHAR", 100, null, null, null, null),
        userId);

    assertThat(env.columnType(table, "title")).isNull();
    assertThat(env.columnType(table, "headline")).isEqualTo("varchar(100)");
  }

  @Test
  @Timeout(value = 60, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 빈_테이블의_기본_키_지정이_메타데이터_잠금에_멈추지_않고_끝난다() {
    useMysqlTenant();
    String table = "mysql_colchg_pk";
    DatasetDetailResponse created = createDataset(table);

    datasetService.updatePrimaryKeys(created.id(), List.of(columnId(created, "qty")), userId);

    assertThat(env.indexExists(table, "ux_" + table + "_pk")).isTrue();
  }

  /**
   * 트랜잭션 안에서 통계를 읽은 뒤 같은 테이블의 DDL 이 멈추지 않아야 한다(WD-1511 리뷰 후속). 제한 20초는 잠금 대기 상한(30초)보다 짧게 둬 회귀를
   * 잡는다.
   */
  @Test
  @Timeout(value = 20, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 트랜잭션_안의_컬럼_통계_뒤_DDL이_메타데이터_잠금에_멈추지_않는다() {
    useMysqlTenant();
    String table = "mysql_colchg_stats";
    DatasetDetailResponse created = createDataset(table);

    fixtureTransactionTemplate.executeWithoutResult(
        status -> {
          assertThat(tableStore.getColumnStats(table, created.columns())).isNotEmpty();
          tableStore.addColumn(table, col("memo", "TEXT"));
        });

    assertThat(env.columnType(table, "memo")).isEqualTo("longtext");
  }

  @Test
  @Timeout(value = 60, unit = TimeUnit.SECONDS, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void TEMP_데이터셋_삭제가_재생성_보관본_정리에서_500_없이_끝난다() {
    useMysqlTenant();
    String table = "mysql_colchg_temp";
    DatasetDetailResponse created = createDataset(table);
    // 파이프라인 없이 TEMP 경로(dropRebuildBackup)를 타도록 출처만 TEMP 로 바꾼다.
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.update(table(name("dataset")))
                .set(field(name("origin_type"), String.class), "TEMP")
                .where(field(name("id"), Long.class).eq(created.id()))
                .execute());

    datasetService.deleteDataset(created.id());

    assertThat(env.tableExists(table)).isFalse();
  }
}
