package com.smartfirehub.ontology.tablesync.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.ontology.tablesync.exception.MappingColumnMissingException;
import com.smartfirehub.support.DatasetLinkTestSupport;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.TestUsers;
import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;

/** 표 그래프 반영의 시스템 읽기(WD-1833) — 사용자 문맥 없이 테넌트 문맥만으로 매핑 열의 행·매핑·온톨로지를 읽는다. */
class TableGraphSyncSourceTest extends IntegrationTestBase {

  @Autowired private TableGraphSyncSource source;
  @Autowired private DatasetService datasetService;
  @Autowired private DataTableRowService rowService;
  @Autowired private MappingRepository mappingRepository;
  @Autowired private OntologyService ontologyService;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;

  private Long userId;
  private Long ontologyId;
  private final List<Long> datasetIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    userId =
        DatasetLinkTestSupport.createMember(
            dsl, fixtureTransactionTemplate, encoder, "wd1833src", DEFAULT_TEST_TENANT_ID);
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1833 읽기", "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.clearContext();
  }

  @AfterEach
  void cleanup() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasetIds.forEach(datasetService::deleteDataset);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, userId, DEFAULT_TEST_TENANT_ID);
  }

  private long tableDataset() {
    String table = "tgsrc_" + System.nanoTime();
    long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    table,
                    table,
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        column("name", "TEXT"),
                        column("price", "DECIMAL"),
                        column("born", "DATE"),
                        column("memo", "TEXT")),
                    null),
                userId)
            .id();
    datasetIds.add(id);
    return id;
  }

  private static DatasetColumnRequest column(String name, String type) {
    return new DatasetColumnRequest(name, name, type, null, true, false, null);
  }

  private void mapping(long datasetId, String status, String priceColumn) {
    mappingRepository.upsert(
        datasetId,
        ontologyId,
        "{\"entities\":[{\"entityType\":\"Item\",\"nameColumn\":\"name\",\"properties\":["
            + "{\"column\":\""
            + priceColumn
            + "\",\"propertyName\":\"price\"},{\"column\":\"born\",\"propertyName\":\"born\"},"
            + "{\"column\":\"name\",\"propertyName\":\"alias\"}]}],\"relations\":[]}",
        status,
        userId);
  }

  @Test
  void open_은_매핑이_쓰는_열만_담고_행은_queryData_와_같다() {
    long id = tableDataset();
    mapping(id, "active", "price");
    TableGraphSyncSource.Snapshot snapshot = source.open(id).orElseThrow();
    Map<String, Object> empty = new HashMap<>();
    empty.put("name", null);
    empty.put("price", null);
    empty.put("born", null);
    empty.put("memo", null);
    rowService.insertBatch(
        snapshot.tableName(),
        List.of("name", "price", "born", "memo"),
        List.of(
            Map.of(
                "name",
                "a",
                "price",
                new BigDecimal("123456789012.123456"),
                "born",
                LocalDate.of(2026, 1, 2),
                "memo",
                "x"),
            empty),
        Map.of("price", "DECIMAL", "born", "DATE"));

    assertThat(snapshot.columns()).containsExactly("name", "price", "born");
    assertThat(snapshot.columnTypes())
        .containsOnly(
            Map.entry("name", "TEXT"), Map.entry("price", "DECIMAL"), Map.entry("born", "DATE"));
    assertThat(snapshot.mapping().ontologyId()).isEqualTo(ontologyId);
    assertThat(snapshot.ontology().domain()).isEqualTo("WD-1833 읽기");

    List<Map<String, Object>> rows = source.rowsAfter(snapshot, 0, 200);
    assertThat(rows)
        .containsExactlyElementsOf(
            rowService.queryData(
                snapshot.tableName(),
                snapshot.columns(),
                null,
                0,
                10,
                null,
                "ASC",
                snapshot.columnTypes()));
    long firstId = ((Number) rows.get(0).get("id")).longValue();
    assertThat(source.rowsAfter(snapshot, firstId, 200)).containsExactly(rows.get(1));
    assertThat(source.countRows(snapshot, java.time.Duration.ofSeconds(60))).hasValue(2);
  }

  @Test
  void open_은_앞서_연결했던_온톨로지까지_담는다() {
    long id = tableDataset();
    mapping(id, "active", "price");
    long before = ontologyId;
    // 다른 온톨로지로 바꾼다 — 앞 온톨로지의 그래프를 정리하려면 그 id 가 남아 있어야 한다.
    long after = OntologyTestSupport.createWithStatus(ontologyService, "WD-1880 읽기", "active");
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    SecurityContextHolder.clearContext();
    ontologyId = after;
    try {
      mapping(id, "active", "price");

      TableGraphSyncSource.Snapshot snapshot = source.open(id).orElseThrow();

      assertThat(snapshot.mapping().ontologyId()).isEqualTo(after);
      assertThat(snapshot.graphOntologyIds()).containsExactly(before, after);
    } finally {
      // 매핑이 새 온톨로지를 가리키므로 데이터셋을 먼저 지운다.
      datasetIds.forEach(datasetService::deleteDataset);
      datasetIds.clear();
      OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, after);
      ontologyId = before;
    }
  }

  @Test
  void 활성_매핑인_표_데이터셋이_아니면_empty() {
    long noMapping = tableDataset();
    long draft = tableDataset();
    mapping(draft, "draft", "price");
    long document =
        DatasetLinkTestSupport.createDocumentDataset(
            datasetService,
            "tgsrc doc " + System.nanoTime(),
            "tgsrc_doc_" + System.nanoTime(),
            userId);
    datasetIds.add(document);
    mapping(document, "active", "price");

    assertThat(source.open(noMapping)).isEmpty();
    assertThat(source.open(draft)).isEmpty();
    assertThat(source.open(document)).isEmpty();
    assertThat(source.open(-1L)).isEmpty();
    // 매핑 조회는 상태를 가리지 않는다 — 도는 중 초안으로 돌아간 것을 호출자가 알아야 한다.
    assertThat(source.mapping(draft)).get().extracting(m -> m.status()).isEqualTo("draft");
    assertThat(source.mapping(noMapping)).isEmpty();
    assertThat(source.ontology(ontologyId).domain()).isEqualTo("WD-1833 읽기");
  }

  @Test
  void 매핑이_쓰는_열이_데이터셋에_없으면_오류() {
    long id = tableDataset();
    mapping(id, "active", "gone");

    assertThatThrownBy(() -> source.open(id))
        .isInstanceOf(MappingColumnMissingException.class)
        .hasMessageContaining("gone");
  }
}
