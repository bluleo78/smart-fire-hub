package com.smartfirehub.vectorstore.qdrant;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.rowsearch.IndexRef;
import com.smartfirehub.dataset.rowsearch.RowFilter;
import com.smartfirehub.dataset.rowsearch.RowSearchIndex;
import com.smartfirehub.dataset.rowsearch.RowSearchService;
import com.smartfirehub.dataset.rowsearch.RowSearchSyncService;
import com.smartfirehub.dataset.rowsearch.SearchIndexSettingsService;
import com.smartfirehub.dataset.rowsearch.SearchSourceReader;
import com.smartfirehub.dataset.rowsearch.SearchSourceStore;
import com.smartfirehub.dataset.rowsearch.dto.RowSearchRequest;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.mysql.MysqlDataRowStore;
import com.smartfirehub.dataset.storage.mysql.MysqlDataTableStore;
import com.smartfirehub.dataset.storage.mysql.MysqlSearchSourceStore;
import com.smartfirehub.dataset.storage.mysql.MysqlSearchSourceStoreTestSupport;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.embedding.EmbeddingProvider;
import com.smartfirehub.embedding.EmbeddingProviderFactory;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.vectorstore.VectorStoreFeatures;
import io.qdrant.client.QdrantClient;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * MySQL 데이터 저장소 테넌트 × qdrant 조합의 행 검색 끝-끝 시험(WD-1513). {@code TiberoQdrantRowSearchLiveTest} 를 본뜬다.
 *
 * <p>Testcontainers MySQL 8.4 의 일회용 테넌트에 원본 테이블을 만들고 <b>진짜 빈</b>으로 확인한다: 색인(동기화) → 검색(하이브리드·의미·키워드,
 * 원본 값은 MySQL 에서 읽음) → 필터(MySQL SQL 로 평가) → 증분(수정 행 재색인) → 교체 두 경로(가져오기 REPLACE 는 같은 세대에서 벡터 재사용,
 * 파이프라인 맞바꾸기는 STALE 뒤 새 세대). 임베딩은 가짜 공급자, 색인은 Testcontainers Qdrant 다. 책갈피 후보는 실제 {@code
 * MysqlSearchSourceStore} 가 MySQL 시계로 잡는다(가짜로 바꾸지 않는다).
 */
class MysqlQdrantRowSearchIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final String SRC = "rs_my_src";
  private static final QdrantProperties PROPS = QdrantTestContainer.properties(1, true);
  private static final List<String> COLUMNS = List.of("content", "status", "cnt", "done", "day");
  private static final Map<String, String> TYPES =
      Map.of(
          "content", "TEXT", "status", "VARCHAR", "cnt", "INTEGER", "done", "BOOLEAN", "day",
          "DATE");

  @DynamicPropertySource
  static void qdrant(DynamicPropertyRegistry r) throws Exception {
    // 컨텍스트가 뜨기 전에 공유 Qdrant 를 비운다(QdrantPlatformSearchIntegrationTest 와 같은 까닭, WD-784·WD-1513 풀테스트 실패).
    // 앱 빈(QdrantVectorStoreLifecycle)은 기동 때 컬렉션 구성을 대조해 다르면 기동을 멈추는데, 같은 JVM 의 다른 시험이 남긴 샤드 2 컬렉션이
    // 있으면 이 클래스의 컨텍스트가 뜨지 않는다. 샤드 수도 PROPS 와 맞춰 앱 기본값(6)으로 만들지 않게 한다.
    try (QdrantClient cleaner = QdrantClientConfig.create(PROPS)) {
      QdrantTestContainer.deleteAllCollections(cleaner);
    }
    QdrantTestContainer.recordInstallType("qdrant");
    r.add("firehub.vector-store.type", () -> "qdrant");
    r.add("firehub.vector-store.qdrant.url", PROPS::url);
    r.add("firehub.vector-store.qdrant.api-key", PROPS::apiKey);
    r.add("firehub.vector-store.qdrant.shard-number", () -> "1");
    r.add("firehub.vector-store.keyword-sweep-enabled", () -> "false");
    r.add("firehub.vector-store.outbox-worker-enabled", () -> "false");
    r.add("firehub.vector-store.reconcile-sweep-enabled", () -> "false");
  }

  @Autowired private MysqlDataTableStore tableStore;
  @Autowired private MysqlDataRowStore rowStore;
  @Autowired private RowSearchService service;
  @Autowired private RowSearchSyncService sync;
  @Autowired private SearchIndexSettingsService settings;
  @Autowired private RowSearchIndex index;
  @Autowired private SearchSourceReader reader;
  @Autowired private VectorStoreFeatures features;
  @Autowired private MysqlSearchSourceStore sourceStore;
  @Autowired private ExternalStoreConnections connections;

  @MockitoBean private EmbeddingProviderFactory embeddingFactory;

  private long datasetId;
  private Long userId;

  /** 가짜 공급자가 받은 원문 — 교체 가져오기 뒤 바뀐 원문만 임베딩하는지 센다. */
  private final List<String> embedded = Collections.synchronizedList(new ArrayList<>());

  @AfterAll
  void restoreInstallType() {
    QdrantTestContainer.recordInstallType("platform");
  }

  @BeforeEach
  void setUp() {
    TenantContext.set(env.tenantId);
    when(embeddingFactory.current())
        .thenAnswer(
            inv ->
                new EmbeddingProvider() {
                  public List<float[]> embed(List<String> texts) {
                    embedded.addAll(texts);
                    return texts.stream()
                        .map(
                            t -> {
                              float[] v = new float[8];
                              v[(t.contains("누수") || t.contains("배관 문제")) ? 0 : 1] = 1f;
                              return v;
                            })
                        .toList();
                  }

                  public String modelId() {
                    return "fake";
                  }

                  public int dimension() {
                    return 8;
                  }
                });
    createSource();
    insert(
        row("파이프 누수 신고", "미처리", 1L, false, LocalDate.parse("2025-12-01")),
        row("소음 민원 A-1023", "완료", 2L, true, LocalDate.parse("2025-12-02")),
        row("누수 재발", "완료", 3L, true, LocalDate.parse("2025-12-03")));
    datasetId =
        inTenantFixture(
            env.tenantId,
            () -> {
              userId = TenantRlsTestSupport.insertUser(dsl, "rs_my_u");
              Long id =
                  dsl.fetchOne(
                          "INSERT INTO dataset(name, table_name, storage_type, origin_type,"
                              + " created_by) VALUES ('rs mysql', ?, 'TABLE', 'SOURCE', ?)"
                              + " RETURNING id",
                          SRC,
                          userId)
                      .get(0, Long.class);
              dsl.execute(
                  "INSERT INTO dataset_column(dataset_id, column_name, display_name, data_type,"
                      + " is_nullable, is_indexed, column_order) VALUES"
                      + " (?, 'content', '내용', 'TEXT', true, false, 0),"
                      + " (?, 'status', '상태', 'VARCHAR', true, false, 1),"
                      + " (?, 'cnt', '건수', 'INTEGER', true, false, 2),"
                      + " (?, 'done', '완료', 'BOOLEAN', true, false, 3),"
                      + " (?, 'day', '일자', 'DATE', true, false, 4)",
                  id,
                  id,
                  id,
                  id,
                  id);
              return id;
            });
    settings.update(datasetId, List.of("content"));
    assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);
    embedded.clear();
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(env.tenantId);
    try {
      index.drop(new IndexRef(env.tenantId, datasetId, SRC));
    } finally {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(SRC));
      inTenantFixture(
          env.tenantId,
          () -> {
            dsl.execute("DELETE FROM dataset_column WHERE dataset_id = ?", datasetId);
            dsl.execute("DELETE FROM dataset WHERE id = ?", datasetId);
            dsl.execute(
                "DELETE FROM vector_outbox WHERE kind IN ('ROWS_ALL_OF_DATASET',"
                    + " 'ROWS_DENSE_OF_DATASET')");
          });
      TenantRlsTestSupport.deleteUser(dsl, userId);
    }
  }

  // ---------- 시험 ----------

  /** qdrant 조합은 MySQL 데이터 저장소 테넌트에서도 행 검색을 켠다. */
  @Test
  void rowSearchIsEnabledForMysqlTenant() {
    assertThat(features.supportsRowSearch(DataStoreBackend.MYSQL)).isTrue();
  }

  /** 색인·하이브리드·의미·키워드 — 원본 값은 MySQL 에서 읽어 돌려준다. */
  @Test
  void indexesAndSearches() {
    var hybrid = service.search(datasetId, req("누수", null, null));
    assertThat(hybrid.indexStatus().status()).isEqualTo("IDLE");
    assertThat(hybrid.indexStatus().indexedRows()).isEqualTo(3);
    assertThat(hybrid.hits())
        .extracting(h -> h.row().get("content"))
        .contains("파이프 누수 신고", "누수 재발");

    var semantic = service.search(datasetId, req("배관 문제", "SEMANTIC", null));
    assertThat(semantic.hits().get(0).row().get("content")).asString().contains("누수");

    var keyword = service.search(datasetId, req("A-1023", "KEYWORD", null));
    assertThat(keyword.hits())
        .extracting(h -> h.row().get("content"))
        .containsExactly("소음 민원 A-1023");
  }

  /** 필터는 MySQL SQL({@code toMysql()})로 평가한다 — 문자열·정수 in·BOOLEAN(TINYINT(1))·DATE 비교. */
  @Test
  void filtersAreEvaluatedOnMysql() {
    var byStatus =
        service.search(
            datasetId, req("누수", "HYBRID", List.of(new RowFilter.Condition("status", "eq", "완료"))));
    assertThat(byStatus.hits())
        .extracting(h -> h.row().get("content"))
        .doesNotContain("파이프 누수 신고")
        .first()
        .isEqualTo("누수 재발");

    var combined =
        service.search(
            datasetId,
            req(
                "누수",
                "HYBRID",
                List.of(
                    new RowFilter.Condition("cnt", "in", List.of(1, 3)),
                    new RowFilter.Condition("done", "eq", true),
                    new RowFilter.Condition("day", "gte", "2025-12-02"))));
    assertThat(combined.hits()).extracting(h -> h.row().get("content")).containsExactly("누수 재발");
  }

  /** 수정한 행은 다음 동기화가 다시 색인한다 — MySQL 시계 책갈피와 UTC {@code _updated_at} 비교가 맞아야 한다. */
  @Test
  void incrementalSyncPicksUpUpdatedRow() {
    long id = idOf("소음 민원 A-1023");
    rowStore.updateRow(SRC, id, List.of("content"), Map.of("content", "배관 누수 새로 접수 B-77"), TYPES);

    assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);

    assertThat(service.search(datasetId, req("B-77", "KEYWORD", null)).hits())
        .extracting(h -> h.row().get("content"))
        .containsExactly("배관 누수 새로 접수 B-77");
    assertThat(service.search(datasetId, req("A-1023", "KEYWORD", null)).hits()).isEmpty();
  }

  /**
   * 파이프라인 교체(임시 테이블 → 원자 RENAME, id 1 부터 다시)는 PG swap 과 같다 — 동기화 전에는 STALE 로 옛 결과를 내보내지 않고, 동기화 뒤에는
   * 새 세대만 보인다.
   */
  @Test
  void swappedTableRebuildsGeneration() throws Exception {
    long before = reader.currentOid(SRC);
    awaitNextSecond(); // CREATE_TIME 은 초 단위 — 같은 초 안의 맞바꾸기는 식별자가 같다(MysqlSearchSourceStore 설명)
    String temp = tableStore.createTempTable(SRC);
    try {
      env.dba(
          "INSERT INTO "
              + env.qualified(temp)
              + " (`content`, `status`, `cnt`, `done`, `day`)"
              + " VALUES ('전혀 다른 행', '완료', 9, 1, '2026-01-01')");
      tableStore.swapTable(SRC, temp);
    } finally {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(temp));
    }
    assertThat(reader.currentOid(SRC)).isNotEqualTo(before);

    var stale = service.search(datasetId, req("누수", null, null));
    assertThat(stale.indexStatus().status()).isEqualTo("STALE");
    assertThat(stale.hits()).isEmpty();

    assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);
    var after = service.search(datasetId, req("다른", "KEYWORD", null));
    assertThat(after.indexStatus().status()).isEqualTo("IDLE");
    assertThat(after.hits()).extracting(h -> h.row().get("content")).containsExactly("전혀 다른 행");
    assertThat(service.search(datasetId, req("누수", "KEYWORD", null)).hits()).isEmpty();
  }

  /**
   * 가져오기 교체(REPLACE)는 같은 테이블을 {@code DELETE FROM} 으로 비우고 새 id 로 다시 넣는다 — 식별자 그대로라 세대가 바뀌지 않는다. 같은
   * 원문은 지금 세대 벡터를 재사용하고 바뀐 원문만 임베딩하며, 옛 id 점은 그 동기화에서 정리돼 색인 행 수가 원본과 같다.
   */
  @Test
  void importReplaceReusesVectorsAndSweepsOldIds() {
    long oid = reader.currentOid(SRC);
    long oldId = idOf("파이프 누수 신고");
    String staging = rowStore.createStagingTable(SRC, COLUMNS);
    try {
      rowStore.insertStagingBatchWithProgress(
          staging,
          COLUMNS,
          List.of(
              row("파이프 누수 신고", "미처리", 1L, false, LocalDate.parse("2025-12-01")),
              row("소음 민원 A-1023", "완료", 2L, true, LocalDate.parse("2025-12-02")),
              row("새로 들어온 정전 D-5", "완료", 4L, true, LocalDate.parse("2025-12-04"))),
          null);
      fixtureTransactionTemplate.executeWithoutResult(
          s -> rowStore.promoteStagingToReplace(staging, SRC, COLUMNS, List.of()));
    } finally {
      rowStore.dropStagingTable(staging);
    }
    assertThat(reader.currentOid(SRC)).isEqualTo(oid);
    assertThat(idOf("파이프 누수 신고")).isNotEqualTo(oldId);

    assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);

    // 원문은 「표시 이름: 값」 꼴이다(SearchConfig.buildSourceText). 같은 원문 둘은 재사용, 새 원문 하나만 임베딩한다.
    assertThat(embedded).containsExactly("내용: 새로 들어온 정전 D-5");
    var status = service.search(datasetId, req("누수", null, null)).indexStatus();
    assertThat(status.status()).isEqualTo("IDLE");
    assertThat(status.indexedRows()).isEqualTo(3);
    var semantic = service.search(datasetId, req("배관 문제", "SEMANTIC", null));
    assertThat(semantic.hits().get(0).row().get("content")).isEqualTo("파이프 누수 신고");
    assertThat(service.search(datasetId, req("재발", "KEYWORD", null)).hits()).isEmpty();
  }

  /**
   * 호출자 트랜잭션에 묶인 MySQL 쓰기(가져오기 등)가 안전 여유보다 오래 열려 있는 동안 동기화가 돌아도, 커밋 뒤 다음 동기화가 그 행을 색인한다(WD-1513
   * Task 8 수정 1). 행의 {@code _updated_at} 은 일찍 찍히고 커밋은 늦다 — 책갈피가 그 행을 넘어가면 영영 빠진다. 35분을 기다리지 않도록 안전
   * 여유를 0 으로 줄여 「여유보다 오래 열린」 상황을 만든다. 열린 묶인 트랜잭션 목록이 없으면 이 시험이 실패한다.
   */
  @Test
  void rowsOfBoundTransactionOpenAcrossSyncAreIndexedAfterCommit() throws Exception {
    CountDownLatch written = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    AtomicReference<Throwable> failure = new AtomicReference<>();
    Thread writer =
        new Thread(
            () -> {
              try {
                TenantContext.runScoped(
                    env.tenantId,
                    () ->
                        fixtureTransactionTemplate.executeWithoutResult(
                            s -> {
                              insert(
                                  row(
                                      "오래 걸린 가져오기 X-1",
                                      "완료",
                                      7L,
                                      true,
                                      LocalDate.parse("2026-02-01")));
                              written.countDown();
                              try {
                                assertThat(release.await(60, TimeUnit.SECONDS)).isTrue();
                              } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                                throw new IllegalStateException(e);
                              }
                            }));
              } catch (Throwable t) {
                failure.set(t);
                written.countDown();
              }
            });
    // 안전 여유를 0 으로 둔 원본 읽기로 reader 의 MySQL 항목을 잠시 바꿔 끼운다(끝나면 원래 빈으로 되돌린다).
    @SuppressWarnings("unchecked")
    Map<DataStoreBackend, SearchSourceStore> readerStores =
        (Map<DataStoreBackend, SearchSourceStore>) ReflectionTestUtils.getField(reader, "stores");
    readerStores.put(
        DataStoreBackend.MYSQL,
        MysqlSearchSourceStoreTestSupport.withSafetyMargin(connections, Duration.ZERO));
    try {
      writer.start();
      assertThat(written.await(60, TimeUnit.SECONDS)).isTrue();
      Thread.sleep(100); // 문장 시각과 책갈피 시각이 확실히 벌어지게

      // 묶인 트랜잭션이 열린 채 동기화 — 아직 커밋되지 않은 행은 보이지 않고, 책갈피가 확정된다.
      assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);
      assertThat(service.search(datasetId, req("X-1", "KEYWORD", null)).hits()).isEmpty();

      release.countDown();
      writer.join(60_000);
      assertThat(failure.get()).isNull();

      assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);
      assertThat(service.search(datasetId, req("X-1", "KEYWORD", null)).hits())
          .extracting(h -> h.row().get("content"))
          .containsExactly("오래 걸린 가져오기 X-1");
    } finally {
      release.countDown();
      writer.join(60_000);
      readerStores.put(DataStoreBackend.MYSQL, sourceStore);
    }
  }

  // ---------- 도우미 ----------

  private RowSearchRequest req(String q, String mode, List<RowFilter.Condition> filters) {
    return new RowSearchRequest(q, mode, 10, filters, null);
  }

  private void createSource() {
    tableStore.createTable(
        SRC,
        List.of(
            col("content", "TEXT"),
            col("status", "VARCHAR", 20),
            col("cnt", "INTEGER"),
            col("done", "BOOLEAN"),
            col("day", "DATE")));
  }

  private static Map<String, Object> row(
      String content, String status, long cnt, boolean done, LocalDate day) {
    Map<String, Object> m = new HashMap<>();
    m.put("content", content);
    m.put("status", status);
    m.put("cnt", cnt);
    m.put("done", done);
    m.put("day", day);
    return m;
  }

  @SafeVarargs
  private void insert(Map<String, Object>... rows) {
    rowStore.insertBatch(SRC, COLUMNS, List.of(rows), TYPES);
  }

  /** content 가 같은 행의 id(DBA 접속으로 원본에서 직접). */
  private long idOf(String content) {
    List<String> ids =
        env.dbaQuery("SELECT `id` FROM " + env.qualified(SRC) + " WHERE `content` = ?", content);
    assertThat(ids).as("행 '%s'", content).hasSize(1);
    return Long.parseLong(ids.get(0));
  }

  /** MySQL 서버 시계가 다음 초로 넘어갈 때까지 기다린다 — 초 단위 CREATE_TIME 이 앞 DDL 과 겹치지 않게. */
  private static void awaitNextSecond() throws Exception {
    LocalDateTime start = serverUtcNow().withNano(0);
    while (!serverUtcNow().withNano(0).isAfter(start)) {
      Thread.sleep(50);
    }
  }

  private static LocalDateTime serverUtcNow() throws Exception {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT UTC_TIMESTAMP(6)")) {
      rs.next();
      return rs.getObject(1, LocalDateTime.class);
    }
  }
}
