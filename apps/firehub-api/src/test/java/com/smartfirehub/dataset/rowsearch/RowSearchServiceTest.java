package com.smartfirehub.dataset.rowsearch;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.rowsearch.dto.RowSearchRequest;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.embedding.EmbeddingException;
import com.smartfirehub.embedding.EmbeddingNotConfiguredException;
import com.smartfirehub.embedding.EmbeddingProvider;
import com.smartfirehub.embedding.EmbeddingProviderFactory;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import tools.jackson.databind.ObjectMapper;

/**
 * 행 검색 E2E(서비스 수준): 모드별 결과·matchedBy·필터·원본 조회·STALE 차단·degraded 폴백·미설정 400. 가짜 임베딩은 텍스트에 '누수'가 있으면
 * 축 0, 없으면 축 1 — 질의 '배관 문제' 는 축 0 으로 보내 의미 검색을 흉내 낸다.
 */
class RowSearchServiceTest extends IntegrationTestBase {

  private static final String SRC = "rs_svc_src";

  @Autowired private RowSearchService service;
  @Autowired private RowSearchSyncService sync;
  @Autowired private SearchIndexSettingsService settings;
  // 포트로 받는다 — 같은 시나리오를 qdrant 조합 하위 클래스(QdrantRowSearchServiceTest)도 돌린다(WD-722).
  @Autowired private RowSearchIndex index;
  @Autowired private DataTableService dataTableService;
  @Autowired private DSLContext dsl;
  // 응답 JSON 모양을 앱과 같은 설정으로 확인한다.
  @Autowired private ObjectMapper objectMapper;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @MockitoBean private EmbeddingProviderFactory embeddingFactory;

  private final AtomicBoolean down = new AtomicBoolean(false);
  // 가짜 공급자의 embed 호출 횟수 — 키워드 전용 데이터셋에서 질의 임베딩조차 시도하지 않는지 본다.
  private final AtomicInteger embedCalls = new AtomicInteger();
  // 색인 이후 임베딩 모델·차원이 바뀐 상황(다음 스윕 전)을 흉내 내려고 가변으로 둔다.
  private volatile String model = "fake";
  private volatile int dim = 1024;
  protected long datasetId;
  private Long userId;

  @BeforeEach
  void setUp() {
    // 이전 실행의 tearDown 실패로 남은 데이터셋·원본·색인 테이블·사용자를 먼저 지운다(unique 위반 연쇄 방지).
    RowSearchTestSupport.cleanup(dsl, dataDsl, dataTableService, SRC);
    when(embeddingFactory.current())
        .thenAnswer(
            inv ->
                new EmbeddingProvider() {
                  public List<float[]> embed(List<String> texts) {
                    embedCalls.incrementAndGet();
                    if (down.get()) throw new EmbeddingException("down");
                    return texts.stream()
                        .map(
                            t -> {
                              float[] v = new float[dim];
                              v[(t.contains("누수") || t.contains("배관 문제")) ? 0 : 1] = 1f;
                              return v;
                            })
                        .toList();
                  }

                  public String modelId() {
                    return model;
                  }

                  public int dimension() {
                    return dim;
                  }
                });
    datasetId =
        inTenantFixture(
            () -> {
              userId = TenantRlsTestSupport.insertUser(dsl, "rs_svc_u");
              Long id =
                  dsl.fetchOne(
                          "INSERT INTO dataset(name, table_name, storage_type, origin_type, created_by) VALUES ('rs svc', ?, 'TABLE', 'SOURCE', ?) RETURNING id",
                          SRC,
                          userId)
                      .get(0, Long.class);
              dsl.execute(
                  "INSERT INTO dataset_column(dataset_id, column_name, display_name, data_type, is_nullable, is_indexed, column_order) VALUES (?, 'content', '내용', 'TEXT', true, false, 0), (?, 'status', '상태', 'VARCHAR', true, false, 1)",
                  id,
                  id);
              dataTableService.createTable(
                  SRC,
                  List.of(
                      new DatasetColumnRequest("content", "내용", "TEXT", null, true, false, null),
                      new DatasetColumnRequest("status", "상태", "VARCHAR", 20, true, false, null)));
              dataDsl.execute(
                  "INSERT INTO "
                      + DataSchema.qualify(SRC)
                      + " (content, status) VALUES ('파이프 누수 신고', '미처리'), ('소음 민원 A-1023', '완료'), ('누수 재발', '완료')");
              return id;
            });
    settings.update(datasetId, List.of("content"));
    sync.sync(datasetId);
  }

  @AfterEach
  void tearDown() {
    inTenantFixture(
        () -> {
          index.drop(new IndexRef(DEFAULT_TEST_TENANT_ID, datasetId, SRC));
          dataTableService.dropTable(SRC);
          // 맞바꿈이 임시 테이블을 원본으로 바꾸므로 남는 것은 없다 — 옛 고정 이름 잔재만 혹시 몰라 지운다(WD-151).
          dataDsl.execute(
              "DROP TABLE IF EXISTS "
                  + DataSchema.qualify(DataTableService.legacyTempTableName(SRC)));
          dsl.execute("DELETE FROM dataset_column WHERE dataset_id = ?", datasetId);
          dsl.execute("DELETE FROM dataset WHERE id = ?", datasetId);
        });
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  private RowSearchRequest req(String q, String mode, List<RowFilter.Condition> filters) {
    return new RowSearchRequest(q, mode, 10, filters, null);
  }

  @Test
  void hybrid_returnsRowsWithMatchedBy_andHydratedValues() {
    var res = service.search(datasetId, req("누수", null, null));
    assertThat(res.indexStatus().status()).isEqualTo("IDLE");
    assertThat(res.degraded()).isFalse();
    assertThat(res.hits()).extracting(h -> h.row().get("content")).contains("파이프 누수 신고", "누수 재발");
    var top = res.hits().get(0);
    assertThat(top.matchedBy()).containsExactlyInAnyOrder("SEMANTIC", "KEYWORD");
  }

  /** WD-2066: AI 가 읽는 행의 TIMESTAMP 는 저장된 벽시계 그대로여야 한다 — 오프셋(+00:00)이 붙으면 UTC 로 잘못 읽는다. */
  @Test
  void hit_timestampValue_isSerializedAsWallClockWithoutOffset() {
    inTenantFixture(
        () -> {
          dsl.execute(
              "INSERT INTO dataset_column(dataset_id, column_name, display_name, data_type, is_nullable, is_indexed, column_order) VALUES (?, 'occurred_at', '발생', 'TIMESTAMP', true, false, 2)",
              datasetId);
          dataDsl.execute(
              "ALTER TABLE " + DataSchema.qualify(SRC) + " ADD COLUMN occurred_at timestamp");
          dataDsl.execute(
              "UPDATE " + DataSchema.qualify(SRC) + " SET occurred_at = '2026-12-26 09:00:00'");
        });

    var res = service.search(datasetId, req("A-1023", "KEYWORD", null));
    String json = objectMapper.writeValueAsString(res);

    assertThat(json).contains("\"occurred_at\":\"2026-12-26T09:00:00\"").doesNotContain("+00:00");
  }

  @Test
  void semantic_findsByMeaningWithoutKeyword() {
    var res = service.search(datasetId, req("배관 문제", "SEMANTIC", null));
    assertThat(res.hits().get(0).row().get("content")).asString().contains("누수");
  }

  @Test
  void keyword_findsExactCode() {
    var res = service.search(datasetId, req("A-1023", "KEYWORD", null));
    assertThat(res.hits()).extracting(h -> h.row().get("content")).containsExactly("소음 민원 A-1023");
  }

  @Test
  void filter_isApplied() {
    var res =
        service.search(
            datasetId, req("누수", "HYBRID", List.of(new RowFilter.Condition("status", "eq", "완료"))));
    // 의미 검색은 limit 까지 전부 돌려주므로 '소음 민원'도 낮은 순위로 섞일 수 있다 — 필터로 '미처리' 행이 빠졌는지와 1위를 본다
    assertThat(res.hits())
        .extracting(h -> h.row().get("content"))
        .doesNotContain("파이프 누수 신고")
        .first()
        .isEqualTo("누수 재발");
    assertThat(res.hits()).allMatch(h -> "완료".equals(h.row().get("status")));
  }

  @Test
  void embeddingDown_hybridDegradesToKeyword_semanticFails() {
    down.set(true);
    var res = service.search(datasetId, req("누수", "HYBRID", null));
    assertThat(res.degraded()).isTrue();
    assertThat(res.hits()).isNotEmpty();
    assertThatThrownBy(() -> service.search(datasetId, req("누수", "SEMANTIC", null)))
        .isInstanceOf(EmbeddingException.class);
  }

  @Test
  void notConfigured_hybridDegradesToKeyword_semanticFails() {
    when(embeddingFactory.current()).thenThrow(new EmbeddingNotConfiguredException());
    var res = service.search(datasetId, req("누수", "HYBRID", null));
    assertThat(res.degraded()).isTrue();
    assertThatThrownBy(() -> service.search(datasetId, req("누수", "SEMANTIC", null)))
        .isInstanceOf(EmbeddingNotConfiguredException.class);
  }

  @Test
  void afterSwap_beforeSweep_returnsStaleAndNoHits() {
    inTenantFixture(
        () -> {
          String tmp = dataTableService.createTempTable(SRC);
          dataDsl.execute(
              "INSERT INTO "
                  + DataSchema.qualify(tmp)
                  + " (content, status) VALUES ('전혀 다른 행', '완료')");
          dataTableService.swapTable(SRC, tmp);
        });

    var res = service.search(datasetId, req("누수", null, null));

    // 예전 벡터(row_id=1 '파이프 누수')가 새 행 id=1('전혀 다른 행')으로 나가면 안 된다
    assertThat(res.indexStatus().status()).isEqualTo("STALE");
    assertThat(res.hits()).isEmpty();
  }

  @Test
  void modelChanged_beforeSweep_hybridDegradesToKeyword_semanticReportsSyncing() {
    // 색인은 fake(1024) 벡터인데 현재 모델이 바뀌었다 — 같은 차원이면 조용히 틀린 결과, 다른 차원이면 pgvector 오류.
    model = "fake-new";

    var hybrid = service.search(datasetId, req("누수", "HYBRID", null));
    assertThat(hybrid.degraded()).isTrue();
    assertThat(hybrid.hits()).isNotEmpty().allMatch(h -> h.matchedBy().equals(List.of("KEYWORD")));

    var semantic = service.search(datasetId, req("배관 문제", "SEMANTIC", null));
    assertThat(semantic.indexStatus().status()).isEqualTo("SYNCING");
    assertThat(semantic.hits()).isEmpty();
  }

  @Test
  void dimensionChanged_beforeSweep_doesNotFail() {
    dim = 768;

    var hybrid = service.search(datasetId, req("누수", "HYBRID", null));
    assertThat(hybrid.degraded()).isTrue();
    assertThat(hybrid.hits()).isNotEmpty();

    var semantic = service.search(datasetId, req("배관 문제", "SEMANTIC", null));
    assertThat(semantic.indexStatus().status()).isEqualTo("SYNCING");
    assertThat(semantic.hits()).isEmpty();
  }

  @Test
  void beforeFirstSweep_reportsSyncingNotStale() {
    // 끄고 다시 켜면 상태 행이 새로 생기고(원본 OID 미기록) 색인 테이블도 없다 — 첫 스윕 전이다.
    settings.update(datasetId, List.of());
    settings.update(datasetId, List.of("content"));

    var res = service.search(datasetId, req("누수", null, null));

    assertThat(res.indexStatus().status()).isEqualTo("SYNCING");
    assertThat(res.hits()).isEmpty();
  }

  @Test
  void hybrid_limitAboveCandidatePool_canBeFilled() {
    // 후보 풀(50)보다 큰 limit 을 요청하면 풀도 limit 만큼 넓혀야 채울 수 있다.
    inTenantFixture(
        () -> {
          dataDsl.execute(
              "INSERT INTO "
                  + DataSchema.qualify(SRC)
                  + " (content, status) SELECT '누수 ' || g, '완료' FROM generate_series(1, 60) g");
        });
    sync.sync(datasetId);
    down.set(true); // 키워드 풀만으로 결정적으로 판별한다

    var res = service.search(datasetId, new RowSearchRequest("누수", "HYBRID", 100, null, null));

    assertThat(res.hits().size()).isGreaterThan(50);
  }

  @Test
  void otherTenant_cannotSearch() {
    // RLS 로 dataset 이 보이지 않아야 한다 — 다른 테넌트 스코프에서는 404 계열
    assertThatThrownBy(
            () ->
                com.smartfirehub.global.tenant.TenantContext.runScopedGet(
                    987_654L, () -> service.search(datasetId, req("누수", null, null))))
        .isInstanceOf(com.smartfirehub.dataset.exception.DatasetNotFoundException.class);
  }

  @Test
  void searchFieldsEmptyButStateLeft_isNotConfigured() {
    // 방어 검사: 상태 행·색인 테이블이 남았는데 검색 대상 필드가 비었으면(컬럼 삭제 경로는 이제 즉시 끄지만, 그 밖의
    // 경로로 필드만 비는 경우) 낡은 색인으로 결과를 내면 안 된다 — 미설정으로 본다(getStatus 의 OFF 판정과 같은 기준).
    inTenantFixture(
        () -> {
          dsl.execute(
              "UPDATE dataset_column SET is_searchable = false WHERE dataset_id = ?", datasetId);
        });

    assertThatThrownBy(() -> service.search(datasetId, req("누수", "KEYWORD", null)))
        .isInstanceOf(SearchIndexNotConfiguredException.class);
  }

  @Test
  void notConfigured_is400Exception() {
    settings.update(datasetId, List.of());
    assertThatThrownBy(() -> service.search(datasetId, req("누수", null, null)))
        .isInstanceOf(SearchIndexNotConfiguredException.class);
  }

  @Test
  void nullFilterElement_isIllegalArgument_not500() {
    // #719: "filters":[null] — 전역 핸들러가 IllegalArgumentException 을 400 으로 바꾼다(NPE 면 500).
    List<RowFilter.Condition> filters = new java.util.ArrayList<>();
    filters.add(null);
    assertThatThrownBy(() -> service.search(datasetId, req("누수", "KEYWORD", filters)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("filters[0]: 조건이 비어 있습니다");
  }

  @Test
  void nulInQueryOrFilterValue_isIllegalArgument_not409() {
    // #719: NUL 이 DB 까지 가면 DataIntegrityViolationException(409)이 된다 — 모든 모드에서 진입부가 400 으로 막는다.
    for (String mode : List.of("KEYWORD", "SEMANTIC", "HYBRID")) {
      assertThatThrownBy(() -> service.search(datasetId, req("누수\u0000신고", mode, null)))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("검색어에 사용할 수 없는 문자(NUL)가 있습니다");
    }
    assertThatThrownBy(
            () ->
                service.search(
                    datasetId,
                    req(
                        "누수",
                        "KEYWORD",
                        List.of(new RowFilter.Condition("status", "eq", "완\u0000료")))))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("filters[0]")
        .hasMessageContaining("NUL");
    // 회귀 가드: NUL 이 없는 같은 요청은 그대로 동작한다.
    assertThat(service.search(datasetId, req("누수", "KEYWORD", null)).hits()).isNotEmpty();
  }

  /**
   * 색인에 남은 의미 벡터 수(키워드 전용 재색인 확인용). PG 색인은 색인 테이블에서 벡터가 있거나 모델 표식이 키워드 전용이 아닌 행을 센다. 엔진마다 저장 위치가 달라
   * 하위 클래스가 바꾼다.
   */
  protected long indexedVectorCount() {
    return inTenantFixture(
        () ->
            dataDsl
                .fetchOne(
                    "SELECT count(*) FROM "
                        + DataSchema.qualify(
                            new IndexRef(DEFAULT_TEST_TENANT_ID, datasetId, SRC).indexTable())
                        + " WHERE embedding IS NOT NULL OR embedding_model IS DISTINCT FROM ?",
                    RowSearchSyncService.KEYWORD_ONLY_MODEL)
                .get(0, Long.class));
  }

  @Test
  void afterSwap_sweepRebuilds_reusingVectorsOfUnchangedRows() {
    // 원본 교체: 같은 내용 한 행 + 새 행. 새 세대(PG 는 새 테이블)로 다시 채우고, 내용이 같은 행은 벡터를 재사용해 임베딩하지 않는다.
    inTenantFixture(
        () -> {
          String tmp = dataTableService.createTempTable(SRC);
          dataDsl.execute(
              "INSERT INTO "
                  + DataSchema.qualify(tmp)
                  + " (content, status) VALUES ('정전 안내', '완료'), ('누수 재발', '완료')");
          dataTableService.swapTable(SRC, tmp);
        });
    embedCalls.set(0);
    assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);
    // '정전 안내' 한 건만 새로 임베딩(한 번의 embed 호출) — '누수 재발' 은 옛 세대 벡터 재사용
    assertThat(embedCalls.get()).isEqualTo(1);

    var hybrid = service.search(datasetId, req("누수", null, null));
    assertThat(hybrid.indexStatus().status()).isEqualTo("IDLE");
    // 옛 세대의 '파이프 누수 신고'(옛 row_id 1)가 새 테이블의 다른 행으로 나가지 않는다
    assertThat(hybrid.hits())
        .extracting(h -> h.row().get("content"))
        .doesNotContain("파이프 누수 신고")
        .first()
        .isEqualTo("누수 재발");
    var semantic = service.search(datasetId, req("배관 문제", "SEMANTIC", null));
    assertThat(semantic.hits()).extracting(h -> h.row().get("content")).first().isEqualTo("누수 재발");
  }

  /** 데이터셋 등급을 바꾼다(tenant 1 시드 등급 이름). */
  private void setLevel(String levelName) {
    inTenantFixture(
        () ->
            dsl.execute(
                "UPDATE dataset SET security_level_id = (SELECT id FROM security_level WHERE name = ?)"
                    + " WHERE id = ?",
                levelName,
                datasetId));
  }

  @Test
  void hybrid_onKeywordOnlyIndex_returnsKeywordHits() {
    // Review Focus 5: 민감 등급 + 임베딩 호스팅 외부(미선언 기본) → 다음 스윕이 키워드 전용(벡터 NULL, vector(1))으로 재색인한다.
    setLevel("민감");
    assertThat(sync.sync(datasetId)).isEqualTo(RowSearchSyncService.Outcome.COMPLETED);
    assertThat(indexedVectorCount()).isZero();

    embedCalls.set(0);
    clearInvocations(embeddingFactory);
    var res = service.search(datasetId, req("누수", "HYBRID", null));

    // 오류·degraded 없이 키워드 결과 + KEYWORD_ONLY. 질의 임베딩도 시도하지 않는다(공급자 해석조차 없음).
    assertThat(res.indexStatus().status()).isEqualTo("KEYWORD_ONLY");
    assertThat(res.degraded()).isFalse();
    assertThat(res.hits()).extracting(h -> h.row().get("content")).contains("파이프 누수 신고", "누수 재발");
    assertThat(res.hits()).allSatisfy(h -> assertThat(h.matchedBy()).containsExactly("KEYWORD"));
    assertThat(embedCalls.get()).isZero();
    verify(embeddingFactory, never()).current();

    // SEMANTIC 은 빈 결과 + KEYWORD_ONLY(의미 검색 불가를 알린다), KEYWORD 는 그대로 동작.
    var sem = service.search(datasetId, req("누수", "SEMANTIC", null));
    assertThat(sem.hits()).isEmpty();
    assertThat(sem.indexStatus().status()).isEqualTo("KEYWORD_ONLY");
    var kw = service.search(datasetId, req("A-1023", "KEYWORD", null));
    assertThat(kw.hits()).extracting(h -> h.row().get("content")).containsExactly("소음 민원 A-1023");
    assertThat(embedCalls.get()).isZero();

    // 등급 하향(내부)으로 다시 허용되면 다음 스윕이 실제 모델로 재색인하고 HYBRID 가 의미 검색까지 쓴다(Review Focus 2).
    setLevel("내부");
    sync.sync(datasetId);
    var back = service.search(datasetId, req("누수", "HYBRID", null));
    assertThat(back.indexStatus().status()).isEqualTo("IDLE");
    assertThat(back.hits().get(0).matchedBy()).containsExactlyInAnyOrder("SEMANTIC", "KEYWORD");
  }
}
