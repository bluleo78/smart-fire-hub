package com.smartfirehub.dataset.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.*;
import com.smartfirehub.dataset.exception.ColumnModificationException;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.exception.DuplicateDatasetNameException;
import com.smartfirehub.dataset.repository.DatasetSort;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TestUsers;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class DatasetServiceTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetDataService datasetDataService;
  @Autowired private DatasetFavoriteService datasetFavoriteService;
  @Autowired private DatasetTagService datasetTagService;

  @Autowired private DSLContext dsl;
  @Autowired private DatasetAccessRepository datasetAccessRepository;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private PasswordEncoder encoder;

  private Long testUserId;
  private Long testCategoryId;

  @BeforeEach
  void setUp() {
    // Create test user
    testUserId =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                encoder,
                "testuser",
                "test@example.com",
                "Password123",
                "Test User",
                DEFAULT_TEST_TENANT_ID)
            .id();

    // Create test category
    testCategoryId =
        dsl.insertInto(DATASET_CATEGORY)
            .set(DATASET_CATEGORY.NAME, "Test Category")
            .set(DATASET_CATEGORY.DESCRIPTION, "Test Description")
            .returning(DATASET_CATEGORY.ID)
            .fetchOne()
            .getId();

    // 목록 조회는 이제 호출자의 열람 자격(보안 등급)으로 걸러진다 — 사용자를 USER 역할 테넌트 멤버로 만들고
    // 인증 컨텍스트를 세운다. 인증이 없으면 가드가 fail-closed 로 빈 목록을 돌려준다(가드를 풀지 않는다).
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(testUserId, null, List.of()));
  }

  @AfterEach
  void clearAuthentication() {
    SecurityContextHolder.clearContext();
  }

  @Test
  void createDataset_withColumns_success() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, false, true, "Name column"),
            new DatasetColumnRequest("age", "Age", "INTEGER", null, true, false, "Age column"));

    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "Test Dataset",
            "test_dataset",
            "Test description",
            testCategoryId,
            "TABLE",
            "SOURCE",
            columns,
            null);

    // When
    DatasetDetailResponse response = datasetService.createDataset(request, testUserId);

    // Then
    assertThat(response.id()).isNotNull();
    assertThat(response.name()).isEqualTo("Test Dataset");
    assertThat(response.tableName()).isEqualTo("test_dataset");
    assertThat(response.columns()).hasSize(2);

    // Verify in DB
    Long count =
        dsl.selectCount()
            .from(DATASET)
            .where(DATASET.NAME.eq("Test Dataset"))
            .fetchOne(0, Long.class);
    assertThat(count).isEqualTo(1);

    Long columnCount =
        dsl.selectCount()
            .from(DATASET_COLUMN)
            .where(DATASET_COLUMN.DATASET_ID.eq(response.id()))
            .fetchOne(0, Long.class);
    assertThat(columnCount).isEqualTo(2);

    // Verify physical table exists
    Long tableExists =
        dataDsl
            .selectCount()
            .from("information_schema.tables")
            .where("table_schema = 'data' AND table_name = 'test_dataset'")
            .fetchOne(0, Long.class);
    assertThat(tableExists).isEqualTo(1);
  }

  @Test
  void createDocumentDatasetSkipsDynamicTable() {
    // DOCUMENT 데이터셋은 데이터가 document_chunk 에 저장되므로 data.<table> 동적 테이블을 만들지 않는다.
    // 빈 컬럼 목록으로 생성해도 성공해야 하며, 물리 테이블은 존재하지 않아야 한다.
    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "Document Dataset",
            "document_dataset",
            "RAG document dataset",
            testCategoryId,
            "DOCUMENT",
            "SOURCE",
            List.of(),
            null);

    DatasetDetailResponse created = datasetService.createDataset(request, testUserId);

    assertThat(created.storageType()).isEqualTo("DOCUMENT");
    assertThat(created.tableName()).isEqualTo("document_dataset");

    Long tableExists =
        dataDsl
            .selectCount()
            .from("information_schema.tables")
            .where("table_schema = 'data' AND table_name = 'document_dataset'")
            .fetchOne(0, Long.class);
    assertThat(tableExists).isEqualTo(0);
  }

  /**
   * WD-2068 — 필드 없는 테이블 데이터셋은 뒤의 행 추가·복제가 SQL 문법 오류(500)가 되므로 만들 때 거절한다. 생략(null)과 빈 목록이 같은 응답이어야
   * 한다.
   */
  @Test
  void createTableDataset_withoutColumns_isRejected() {
    for (String storageType : Arrays.asList(null, "TABLE", "table", "UNKNOWN")) {
      for (List<DatasetColumnRequest> columns :
          Arrays.asList(null, List.<DatasetColumnRequest>of())) {
        CreateDatasetRequest request =
            new CreateDatasetRequest(
                "No Columns", "tbl_no_columns", null, null, storageType, null, columns, null);

        assertThatThrownBy(() -> datasetService.createDataset(request, testUserId))
            .isInstanceOf(ColumnModificationException.class)
            .hasMessage(DatasetService.COLUMNS_REQUIRED_MESSAGE);
      }
    }

    // 거절되면 데이터셋 행도 물리 테이블도 남지 않는다(물리 테이블은 데이터 저장소 DSL 로 본다, WD-494).
    assertThat(dsl.fetchCount(DATASET, DATASET.NAME.eq("No Columns"))).isZero();
    Long tableExists =
        dataDsl
            .selectCount()
            .from("information_schema.tables")
            .where("table_schema = 'data' AND table_name = 'tbl_no_columns'")
            .fetchOne(0, Long.class);
    assertThat(tableExists).isZero();

    // 같은 이름·테이블명으로 필드를 넣으면 만들어진다.
    DatasetDetailResponse created =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "No Columns",
                "tbl_no_columns",
                null,
                null,
                null,
                null,
                List.of(new DatasetColumnRequest("c1", "C1", "TEXT", null, true, false, null)),
                null),
            testUserId);
    assertThat(created.columns()).hasSize(1);
  }

  /** 문서 데이터셋은 필드가 원래 없으므로 columns 를 생략해도 만들어진다(WD-510 의 500 방지 유지). */
  @Test
  void createDocumentDataset_omittedColumns_succeeds() {
    DatasetDetailResponse created =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Doc Omitted", "doc_omitted", null, null, "DOCUMENT", null, null, null),
            testUserId);

    assertThat(created.storageType()).isEqualTo("DOCUMENT");
  }

  /** 예약 출처 거절이 필드 검사보다 먼저다 — 기존 응답 코드를 바꾸지 않는다. */
  @Test
  void createDataset_reservedOriginWithoutColumns_reportsOriginFirst() {
    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "Temp Empty", "temp_empty", null, null, null, "TEMP", List.of(), null);

    assertThatThrownBy(() -> datasetService.createDataset(request, testUserId))
        .isInstanceOf(CodedApiException.class)
        .extracting(e -> ((CodedApiException) e).code())
        .isEqualTo(DatasetService.ORIGIN_RESERVED_CODE);
  }

  @Test
  void addColumn_documentDataset_throwsIllegalArgument() {
    // DOCUMENT 데이터셋은 동적 테이블/컬럼이 없으므로 컬럼 추가는 400(IllegalArgumentException)으로 거부되어야 한다.
    DatasetDetailResponse doc =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Doc AddCol", "doc_addcol", null, null, "DOCUMENT", "SOURCE", List.of(), null),
            testUserId);

    AddColumnRequest req = new AddColumnRequest("c1", "C1", "TEXT", null, true, false, null);

    assertThatThrownBy(() -> datasetService.addColumn(doc.id(), req))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void createDataset_duplicateName_throwsException() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    CreateDatasetRequest request1 =
        new CreateDatasetRequest(
            "Duplicate", "table1", null, null, "TABLE", "SOURCE", columns, null);

    datasetService.createDataset(request1, testUserId);

    CreateDatasetRequest request2 =
        new CreateDatasetRequest(
            "Duplicate", "table2", null, null, "TABLE", "SOURCE", columns, null);

    // When/Then
    assertThatThrownBy(() -> datasetService.createDataset(request2, testUserId))
        .isInstanceOf(DuplicateDatasetNameException.class);
  }

  @Test
  void getDatasets_withFilters_returnsFilteredList() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    datasetService.createDataset(
        new CreateDatasetRequest(
            "Dataset A", "dataset_a", null, testCategoryId, "TABLE", "SOURCE", columns, null),
        testUserId);

    datasetService.createDataset(
        new CreateDatasetRequest(
            "Dataset B", "dataset_b", null, null, "TABLE", "DERIVED", columns, null),
        testUserId);

    // When
    PageResponse<DatasetResponse> result =
        datasetService.getDatasets(
            testCategoryId,
            null,
            null,
            false,
            null,
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);

    // Then
    assertThat(result.content()).hasSize(1);
    assertThat(result.content().get(0).name()).isEqualTo("Dataset A");
  }

  @Test
  void getDatasets_searchMatchesTagName() {
    // 대규모 디스커버리(#282): search 키워드가 태그명에도 매칭되어야 한다.
    // 이름/테이블/컬럼에는 없고 오직 태그에만 있는 토큰으로 태그 JOIN 경로를 검증한다.
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse tagged =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Plain DS", "plain_ds", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);
    datasetService.createDataset(
        new CreateDatasetRequest(
            "Other DS", "other_ds", null, null, "TABLE", "SOURCE", columns, null),
        testUserId);
    datasetTagService.addTag(tagged.id(), "zztagkw", testUserId);

    PageResponse<DatasetResponse> result =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            "zztagkw",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);

    assertThat(result.content()).hasSize(1);
    assertThat(result.content().get(0).id()).isEqualTo(tagged.id());
  }

  @Test
  void getDatasets_searchMatchesCategoryName() {
    // 대규모 디스커버리(#282): search 키워드가 카테고리명에도 매칭되어야 한다.
    Long catId =
        dsl.insertInto(DATASET_CATEGORY)
            .set(DATASET_CATEGORY.NAME, "zzcatkw Category")
            .returning(DATASET_CATEGORY.ID)
            .fetchOne()
            .getId();
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse inCat =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Plain DS2", "plain_ds2", null, catId, "TABLE", "SOURCE", columns, null),
            testUserId);
    datasetService.createDataset(
        new CreateDatasetRequest(
            "Other DS2", "other_ds2", null, null, "TABLE", "SOURCE", columns, null),
        testUserId);

    PageResponse<DatasetResponse> result =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            "zzcatkw",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);

    assertThat(result.content()).hasSize(1);
    assertThat(result.content().get(0).id()).isEqualTo(inCat.id());
  }

  @Test
  void updateDataset_success() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Original Name",
                "original_table",
                "Original description",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    UpdateDatasetRequest updateRequest =
        new UpdateDatasetRequest("Updated Name", "Updated description", testCategoryId);

    // When
    datasetService.updateDataset(dataset.id(), updateRequest, testUserId);

    // Then
    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.name()).isEqualTo("Updated Name");
    assertThat(updated.description()).isEqualTo("Updated description");
    assertThat(updated.category()).isNotNull();
    assertThat(updated.category().id()).isEqualTo(testCategoryId);
  }

  @Test
  void addColumn_toExistingDataset_success() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Test Dataset", "test_table", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    AddColumnRequest addColumnRequest =
        new AddColumnRequest(
            "new_column", "New Column", "INTEGER", null, true, false, "New column description");

    // When
    DatasetColumnResponse newColumn = datasetService.addColumn(dataset.id(), addColumnRequest);

    // Then
    assertThat(newColumn.columnName()).isEqualTo("new_column");
    assertThat(newColumn.displayName()).isEqualTo("New Column");

    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.columns()).hasSize(2);
  }

  @Test
  void reorderColumns_success() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("col_a", "Column A", "TEXT", null, true, false, null),
            new DatasetColumnRequest("col_b", "Column B", "INTEGER", null, true, false, null),
            new DatasetColumnRequest("col_c", "Column C", "BOOLEAN", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Reorder Test", "reorder_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    // Original order: col_a(0), col_b(1), col_c(2)
    List<DatasetColumnResponse> originalColumns = dataset.columns();
    assertThat(originalColumns).hasSize(3);
    assertThat(originalColumns.get(0).columnName()).isEqualTo("col_a");
    assertThat(originalColumns.get(1).columnName()).isEqualTo("col_b");
    assertThat(originalColumns.get(2).columnName()).isEqualTo("col_c");

    // Reorder to: col_c, col_a, col_b
    List<Long> reorderedIds =
        List.of(
            originalColumns.get(2).id(), originalColumns.get(0).id(), originalColumns.get(1).id());

    // When
    datasetService.reorderColumns(dataset.id(), new ReorderColumnsRequest(reorderedIds));

    // Then
    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.columns().get(0).columnName()).isEqualTo("col_c");
    assertThat(updated.columns().get(1).columnName()).isEqualTo("col_a");
    assertThat(updated.columns().get(2).columnName()).isEqualTo("col_b");
  }

  @Test
  void reorderColumns_missingColumn_throwsException() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("col_a", "Column A", "TEXT", null, true, false, null),
            new DatasetColumnRequest("col_b", "Column B", "INTEGER", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Reorder Fail Test",
                "reorder_fail_test",
                null,
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    List<Long> incompleteIds = List.of(dataset.columns().get(0).id());

    // When/Then
    assertThatThrownBy(
            () ->
                datasetService.reorderColumns(
                    dataset.id(), new ReorderColumnsRequest(incompleteIds)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("필드 순서 요청이 데이터셋의 필드 목록과 일치하지 않습니다.");
  }

  @Test
  void reorderColumns_duplicateIds_throwsException() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("col_a", "Column A", "TEXT", null, true, false, null),
            new DatasetColumnRequest("col_b", "Column B", "INTEGER", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Reorder Dup Test",
                "reorder_dup_test",
                null,
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    Long firstColId = dataset.columns().get(0).id();
    List<Long> duplicateIds = List.of(firstColId, firstColId);

    // When/Then
    assertThatThrownBy(
            () ->
                datasetService.reorderColumns(
                    dataset.id(), new ReorderColumnsRequest(duplicateIds)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("필드 순서 요청에 같은 필드가 두 번 들어 있습니다.");
  }

  @Test
  void reorderColumns_nonExistentDataset_throwsException() {
    // When/Then
    assertThatThrownBy(
            () ->
                datasetService.reorderColumns(999999L, new ReorderColumnsRequest(List.of(1L, 2L))))
        .isInstanceOf(DatasetNotFoundException.class)
        // WD-240: 영어 「Dataset not found: N」 대신 한국어·번호 없는 문구
        .hasMessage("데이터셋을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");
  }

  /** 삭제 기록 시험용 — 컬럼 하나짜리 데이터셋을 만든다(DOCUMENT 는 컬럼이 없다). */
  private long createForDeletion(String tableName, String storageType, String originType) {
    List<DatasetColumnRequest> columns =
        "DOCUMENT".equals(storageType)
            ? List.of()
            : List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    return datasetService
        .createDataset(
            new CreateDatasetRequest(
                tableName, tableName, null, null, storageType, originType, columns, null),
            testUserId)
        .id();
  }

  /** 지운 데이터셋의 테이블 이름과 당시 등급이 남아야 뒤에 그 테이블을 읽는 SQL 을 등급으로 가릴 수 있다(WD-2043). */
  @Test
  void deleteDataset_recordsTableNameAndLevel() {
    long id = createForDeletion("del_recorded", "TABLE", "SOURCE");
    String levelName =
        dsl.select(SECURITY_LEVEL.NAME)
            .from(DATASET)
            .join(SECURITY_LEVEL)
            .on(SECURITY_LEVEL.ID.eq(DATASET.SECURITY_LEVEL_ID))
            .where(DATASET.ID.eq(id))
            .fetchOne(SECURITY_LEVEL.NAME);

    datasetService.deleteDataset(id);

    var records = datasetAccessRepository.findDeletedTables(List.of("del_recorded"));
    assertThat(records.get("del_recorded"))
        .extracting(r -> r.level().name())
        .containsExactly(levelName);
  }

  /** TEMP 데이터셋은 러너가 만들고 지우는 작업 테이블이라 기록하지 않는다. */
  @Test
  void deleteDataset_temp_notRecorded() {
    // TEMP 는 러너만 만들 수 있어(일반 생성은 400) SOURCE 로 만든 뒤 유형만 바꾼다.
    long id = createForDeletion("del_temp", "TABLE", "SOURCE");
    dsl.update(DATASET).set(DATASET.ORIGIN_TYPE, "TEMP").where(DATASET.ID.eq(id)).execute();

    datasetService.deleteDataset(id);

    assertThat(datasetAccessRepository.findDeletedTables(List.of("del_temp"))).isEmpty();
  }

  /** DOCUMENT 데이터셋은 SQL 로 읽는 물리 테이블이 없어 기록하지 않는다. */
  @Test
  void deleteDataset_document_notRecorded() {
    long id = createForDeletion("del_doc", "DOCUMENT", "SOURCE");

    datasetService.deleteDataset(id);

    assertThat(datasetAccessRepository.findDeletedTables(List.of("del_doc"))).isEmpty();
  }

  @Test
  void deleteDataset_removesDataAndTable() {
    // Given
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "To Delete", "to_delete", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    Long datasetId = dataset.id();

    // When
    datasetService.deleteDataset(datasetId);

    // Then
    assertThatThrownBy(() -> datasetService.getDatasetById(datasetId))
        .isInstanceOf(DatasetNotFoundException.class);

    // Verify columns deleted
    Long columnCount =
        dsl.selectCount()
            .from(DATASET_COLUMN)
            .where(DATASET_COLUMN.DATASET_ID.eq(datasetId))
            .fetchOne(0, Long.class);
    assertThat(columnCount).isEqualTo(0);

    // Verify physical table dropped
    Long tableExists =
        dataDsl
            .selectCount()
            .from("information_schema.tables")
            .where("table_schema = 'data' AND table_name = 'to_delete'")
            .fetchOne(0, Long.class);
    assertThat(tableExists).isEqualTo(0);
  }

  // =========================================================================
  // Helper
  // =========================================================================

  private DatasetDetailResponse createTestDatasetWithData(String name, String tableName) {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null),
            new DatasetColumnRequest("value", "Value", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                name, tableName, null, testCategoryId, "TABLE", "SOURCE", columns, null),
            testUserId);

    datasetDataService.addRow(
        dataset.id(), new RowDataRequest(Map.of("name", "Alice", "value", 100)));
    datasetDataService.addRow(
        dataset.id(), new RowDataRequest(Map.of("name", "Bob", "value", 200)));

    return datasetService.getDatasetById(dataset.id());
  }

  // =========================================================================
  // 2-1. SQL Query
  // =========================================================================

  @Test
  void executeQuery_selectOnDataset_success() {
    DatasetDetailResponse dataset = createTestDatasetWithData("Query Test", "query_test");
    SqlQueryRequest request = new SqlQueryRequest("SELECT * FROM data.query_test", 100);

    SqlQueryResponse response = datasetDataService.executeQuery(dataset.id(), request, testUserId);

    assertThat(response.queryType()).isEqualTo("SELECT");
    assertThat(response.error()).isNull();
    assertThat(response.rows()).hasSize(2);
  }

  @Test
  void executeQuery_insertOnDataset_success() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Insert Query Test", "insert_query_test");
    SqlQueryRequest request =
        new SqlQueryRequest(
            "INSERT INTO data.insert_query_test (name, value) VALUES ('Charlie', 300)", 100);

    SqlQueryResponse response = datasetDataService.executeQuery(dataset.id(), request, testUserId);

    assertThat(response.queryType()).isEqualTo("INSERT");
    assertThat(response.affectedRows()).isEqualTo(1);
    assertThat(response.error()).isNull();
  }

  /**
   * DB 실행 단계 오류(0 으로 나누기)는 이력에 실패로 기록된다.
   *
   * <p>보안 등급(S2) 이후 "존재하지 않는 테이블"은 실행 전에 관문이 숨김 테이블과 같은 403({@code DATASET_SQL_ACCESS_DENIED})으로
   * 거부한다(존재 은닉 — {@link #executeQuery_nonExistentTable_isDeniedBeforeExecution}). 그래서 판정을 통과하는 볼 수
   * 있는 데이터셋 테이블에서 실행 단계에서만 실패하는 입력으로 바꿨다.
   *
   * <p>예전에는 "FORM" 오타 같은 SQL 문법 오류도 DB 실행까지 도달해 이 경로로 기록됐지만, 이제 문법 오류는 검증기가 실행 전에 {@code
   * UnsafeSqlException}으로 거부하고(#385 Task 3) {@code DatasetDataService#executeQuery}는 그 예외를 잡지 않고
   * 그대로 전파하므로 이력 저장 코드에 도달하지 못한다(폴백을 두지 않은 이유는 검증 우회 방지 — DataTableQueryService 주석 참고). 이 테스트는 "이력
   * 저장" 자체를 검증하는 것이 목적이므로, 검증기를 통과하지만 실행 단계에서 실패하는 입력으로 바꾼다.
   */
  @Test
  void executeQuery_executionError_savesHistory() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Execution Error Test", "execution_error_test");
    SqlQueryRequest request =
        new SqlQueryRequest("SELECT 1 / 0 AS boom FROM data.execution_error_test", 100);

    SqlQueryResponse response = datasetDataService.executeQuery(dataset.id(), request, testUserId);

    assertThat(response.error()).contains("division by zero");

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);
    assertThat(history.content()).isNotEmpty();
    boolean foundFailed = history.content().stream().anyMatch(h -> !h.success());
    assertThat(foundFailed).isTrue();
  }

  /**
   * {@code SqlValidator} 거부({@code UnsafeSqlException}, 예: 다른 스키마 참조)는 이력에 남지 않는다 — {@code
   * DataTableQueryService#executeQuery}가 {@code stripAndValidate} 통과 후 {@code
   * sqlValidator.validate} 단계에서 예외를 던지고, {@link DatasetDataService#executeQuery}가 그것을 잡지 않으므로
   * {@code queryHistoryRepository.save}에 도달하기 전에 전파된다(#385 Task 3). 파싱 실패 폴백을 두지 않기로 한 결정으로 생긴 이력
   * 손실이 새로 생긴 것이 아니라 이 예외 클래스가 원래 갖던 동작임을 고정한다.
   *
   * <p>입력은 반드시 {@code stripAndValidate}(키워드 화이트리스트·멀티 스테이트먼트 검사)를 통과해 {@code SqlValidator} 까지 도달하는
   * 형태여야 한다 — 리뷰에서 지적된 대로, 세미콜론이 있는 멀티 스테이트먼트는 그 앞 단계에서 이미 {@code SqlQueryException}으로 걸러져 이 경로를
   * 검증하지 못한다.
   */
  /** 쿼리 이력에도 응답과 같은 정리된 문구가 저장된다 — jOOQ 메아리·내부 행 제한(LIMIT) 없이 한국어 안내와 SQLState 가 남는다(WD-421). */
  @Test
  void executeQuery_undefinedColumn_savesCleanedErrorInHistory() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Clean Error Test", "clean_error_test");
    SqlQueryRequest request = new SqlQueryRequest("SELECT nope FROM data.clean_error_test", 1000);

    SqlQueryResponse response = datasetDataService.executeQuery(dataset.id(), request, testUserId);

    assertThat(response.error())
        .doesNotContain("SQL [")
        .doesNotContain("LIMIT")
        .contains("SQLState: 42703")
        .startsWith(AdhocSqlErrorMessages.UNDEFINED_COLUMN_GUIDE);

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);
    QueryHistoryResponse failed =
        history.content().stream().filter(h -> !h.success()).findFirst().orElseThrow();
    assertThat(failed.error()).isEqualTo(response.error());
  }

  @Test
  void executeQuery_unsafeSqlRejected_doesNotSaveHistory() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Unsafe Sql Reject Test", "unsafe_sql_reject_test");
    // 보안 등급(S2): 다른 스키마 참조("public"."user")는 이제 검증기보다 먼저 관문이 403 으로 거부한다(아래
    // executeQuery_otherSchema_isDeniedBeforeValidation). 검증기 거부 경로를 계속 고정하려고, 판정은 통과하는(볼 수 있는
    // 데이터셋 테이블만 참조) 차단 함수 호출로 바꿨다.
    SqlQueryRequest request =
        new SqlQueryRequest(
            "SELECT set_config('search_path', 'public', false) FROM data.unsafe_sql_reject_test",
            100);

    assertThatThrownBy(() -> datasetDataService.executeQuery(dataset.id(), request, testUserId))
        .isInstanceOf(com.smartfirehub.pipeline.exception.UnsafeSqlException.class);

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);
    assertThat(history.content()).isEmpty();
  }

  /**
   * {@code stripAndValidate} 거부({@code SqlQueryException}, 예: 멀티 스테이트먼트)도 {@code
   * UnsafeSqlException}과 동일하게 이력에 남지 않는다 — 같은 이유({@code DatasetDataService#executeQuery}에 catch
   * 없음)로 두 예외 경로가 대칭이다. 위 {@code executeQuery_unsafeSqlRejected_doesNotSaveHistory}와 짝을 이루는 테스트.
   */
  @Test
  void executeQuery_sqlQueryExceptionRejected_doesNotSaveHistory() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Multi Statement Reject Test", "multi_statement_reject_test");
    SqlQueryRequest request =
        new SqlQueryRequest("SELECT 1; DROP TABLE data.multi_statement_reject_test", 100);

    assertThatThrownBy(() -> datasetDataService.executeQuery(dataset.id(), request, testUserId))
        .isInstanceOf(com.smartfirehub.dataset.exception.SqlQueryException.class);

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);
    assertThat(history.content()).isEmpty();
  }

  /** 보안 등급(S2): 다른 스키마 참조는 검증기 전에 관문이 403 으로 거부하고 이력에 남지 않는다. */
  @Test
  void executeQuery_otherSchema_isDeniedBeforeValidation() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Other Schema Deny Test", "other_schema_deny_test");
    SqlQueryRequest request = new SqlQueryRequest("SELECT * FROM \"public\".\"user\"", 100);

    assertThatThrownBy(() -> datasetDataService.executeQuery(dataset.id(), request, testUserId))
        .isInstanceOf(CodedApiException.class)
        .extracting(e -> ((CodedApiException) e).code())
        .isEqualTo("DATASET_SQL_ACCESS_DENIED");

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);
    assertThat(history.content()).isEmpty();
  }

  /** 보안 등급(S2): 없는 테이블은 숨김 테이블과 같은 403 — 실행 전에 거부되어 이력에 남지 않는다(존재 은닉). */
  @Test
  void executeQuery_nonExistentTable_isDeniedBeforeExecution() {
    DatasetDetailResponse dataset =
        createTestDatasetWithData("Missing Table Deny Test", "missing_table_deny_test");
    SqlQueryRequest request = new SqlQueryRequest("SELECT * FROM non_existent_table_xyz", 100);

    assertThatThrownBy(() -> datasetDataService.executeQuery(dataset.id(), request, testUserId))
        .isInstanceOf(CodedApiException.class)
        .extracting(e -> ((CodedApiException) e).code())
        .isEqualTo("DATASET_SQL_ACCESS_DENIED");

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);
    assertThat(history.content()).isEmpty();
  }

  @Test
  void executeQuery_nonExistentDataset_throwsNotFound() {
    SqlQueryRequest request = new SqlQueryRequest("SELECT 1", 100);

    assertThatThrownBy(() -> datasetDataService.executeQuery(999999L, request, testUserId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  @Test
  void getQueryHistory_returnsPagedResults() {
    DatasetDetailResponse dataset = createTestDatasetWithData("History Test", "history_test");

    datasetDataService.executeQuery(
        dataset.id(), new SqlQueryRequest("SELECT * FROM data.history_test", 100), testUserId);
    datasetDataService.executeQuery(
        dataset.id(),
        new SqlQueryRequest("SELECT * FROM data.history_test LIMIT 1", 100),
        testUserId);

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);

    assertThat(history.content()).hasSizeGreaterThanOrEqualTo(2);
    assertThat(history.totalElements()).isGreaterThanOrEqualTo(2);
  }

  @Test
  void getQueryHistory_emptyDataset_returnsEmptyPage() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Empty History", "empty_history", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    PageResponse<QueryHistoryResponse> history =
        datasetDataService.getQueryHistory(dataset.id(), 0, 10);

    assertThat(history.content()).isEmpty();
    assertThat(history.totalElements()).isEqualTo(0);
  }

  // =========================================================================
  // 2-2. Manual Row Entry
  // =========================================================================

  @Test
  void addRow_validData_returnsRowData() {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null),
            new DatasetColumnRequest("age", "Age", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "AddRow Test", "addrow_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    RowDataResponse row =
        datasetDataService.addRow(
            dataset.id(), new RowDataRequest(Map.of("name", "Alice", "age", 25)));

    assertThat(row.id()).isNotNull().isPositive();
    assertThat(row.data().get("name")).isEqualTo("Alice");
  }

  @Test
  void addRow_invalidType_throwsException() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("score", "Score", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "InvalidType Test",
                "invalidtype_test",
                null,
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    assertThatThrownBy(
            () ->
                datasetDataService.addRow(
                    dataset.id(), new RowDataRequest(Map.of("score", "not_a_number"))))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void updateRow_existingRow_success() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "UpdateRow Test", "updaterow_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    RowDataResponse added =
        datasetDataService.addRow(dataset.id(), new RowDataRequest(Map.of("name", "Before")));

    datasetDataService.updateRow(
        dataset.id(), added.id(), new RowDataRequest(Map.of("name", "After")));

    RowDataResponse updated = datasetDataService.getRow(dataset.id(), added.id());
    assertThat(updated.data().get("name")).isEqualTo("After");
  }

  @Test
  void getRow_existingRow_returnsData() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("title", "Title", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "GetRow Test", "getrow_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    RowDataResponse added =
        datasetDataService.addRow(dataset.id(), new RowDataRequest(Map.of("title", "Hello World")));

    RowDataResponse row = datasetDataService.getRow(dataset.id(), added.id());

    assertThat(row.id()).isEqualTo(added.id());
    assertThat(row.data().get("title")).isEqualTo("Hello World");
  }

  @Test
  void addRow_nonExistentDataset_throwsNotFound() {
    assertThatThrownBy(
            () -> datasetDataService.addRow(999999L, new RowDataRequest(Map.of("col1", "value"))))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // =========================================================================
  // 2-3. Clone Dataset
  // =========================================================================

  @Test
  void cloneDataset_withData_success() {
    DatasetDetailResponse source = createTestDatasetWithData("Clone Source", "clone_source");

    CloneDatasetRequest cloneRequest =
        new CloneDatasetRequest("Clone Target", "clone_target", null, true, false);

    DatasetDetailResponse cloned =
        datasetService.cloneDataset(source.id(), cloneRequest, testUserId);

    assertThat(cloned.name()).isEqualTo("Clone Target");
    assertThat(cloned.tableName()).isEqualTo("clone_target");
    assertThat(cloned.rowCount()).isEqualTo(source.rowCount());
    assertThat(cloned.columns()).hasSameSizeAs(source.columns());
  }

  @Test
  void cloneDataset_schemaOnly_success() {
    DatasetDetailResponse source =
        createTestDatasetWithData("Clone Schema Src", "clone_schema_src");

    CloneDatasetRequest cloneRequest =
        new CloneDatasetRequest("Clone Schema Tgt", "clone_schema_tgt", null, false, false);

    DatasetDetailResponse cloned =
        datasetService.cloneDataset(source.id(), cloneRequest, testUserId);

    assertThat(cloned.rowCount()).isEqualTo(0);
    assertThat(cloned.columns()).hasSameSizeAs(source.columns());
  }

  /**
   * 기밀(허용 목록 필요) 데이터셋의 사본은 같은 등급 + 허용 목록(사용자·역할 항목) 복사 + 감사 1건이어야 한다. cloneDataset 의
   * inheritFromSource 호출을 지우면 사본이 기본 등급·빈 목록이 되어 이 테스트가 실패한다.
   */
  @Test
  void cloneDataset_inheritsLevelAllowlistAndAudits() {
    DatasetDetailResponse source = createTestDatasetWithData("Clone Sec Src", "clone_sec_src");
    Long secretLevel =
        dsl.select(SECURITY_LEVEL.ID)
            .from(SECURITY_LEVEL)
            .where(SECURITY_LEVEL.NAME.eq("기밀"))
            .fetchSingle(SECURITY_LEVEL.ID);
    dsl.update(DATASET)
        .set(DATASET.SECURITY_LEVEL_ID, secretLevel)
        .where(DATASET.ID.eq(source.id()))
        .execute();
    Long roleId =
        dsl.insertInto(ROLE)
            .set(ROLE.NAME, "clone_sec_role")
            .set(ROLE.IS_SYSTEM, false)
            .returning(ROLE.ID)
            .fetchSingle(ROLE.ID);
    dsl.insertInto(DATASET_ACCESS_GRANT)
        .set(DATASET_ACCESS_GRANT.DATASET_ID, source.id())
        .set(DATASET_ACCESS_GRANT.USER_ID, testUserId)
        .execute();
    dsl.insertInto(DATASET_ACCESS_GRANT)
        .set(DATASET_ACCESS_GRANT.DATASET_ID, source.id())
        .set(DATASET_ACCESS_GRANT.ROLE_ID, roleId)
        .execute();

    DatasetDetailResponse cloned =
        datasetService.cloneDataset(
            source.id(),
            new CloneDatasetRequest("Clone Sec Tgt", "clone_sec_tgt", null, false, false),
            testUserId);

    assertThat(
            dsl.select(DATASET.SECURITY_LEVEL_ID)
                .from(DATASET)
                .where(DATASET.ID.eq(cloned.id()))
                .fetchSingle(DATASET.SECURITY_LEVEL_ID))
        .isEqualTo(secretLevel);
    assertThat(
            dsl.select(DATASET_ACCESS_GRANT.USER_ID, DATASET_ACCESS_GRANT.ROLE_ID)
                .from(DATASET_ACCESS_GRANT)
                .where(DATASET_ACCESS_GRANT.DATASET_ID.eq(cloned.id()))
                .fetch()
                .map(
                    r ->
                        r.get(DATASET_ACCESS_GRANT.USER_ID)
                            + "/"
                            + r.get(DATASET_ACCESS_GRANT.ROLE_ID)))
        .containsExactlyInAnyOrder(testUserId + "/null", "null/" + roleId);
    assertThat(
            dsl.fetchCount(
                AUDIT_LOG,
                AUDIT_LOG
                    .RESOURCE_ID
                    .eq(String.valueOf(cloned.id()))
                    .and(AUDIT_LOG.ACTION_TYPE.eq("DATASET_SECURITY_LEVEL_CHANGE"))))
        .isEqualTo(1);
  }

  @Test
  void cloneDataset_withTags_copiesTags() {
    DatasetDetailResponse source = createTestDatasetWithData("Clone Tag Src", "clone_tag_src");
    datasetTagService.addTag(source.id(), "important", testUserId);
    datasetTagService.addTag(source.id(), "production", testUserId);

    CloneDatasetRequest cloneRequest =
        new CloneDatasetRequest("Clone Tag Tgt", "clone_tag_tgt", null, false, true);

    DatasetDetailResponse cloned =
        datasetService.cloneDataset(source.id(), cloneRequest, testUserId);

    assertThat(cloned.tags()).containsExactlyInAnyOrder("important", "production");
  }

  @Test
  void cloneDataset_duplicateName_throwsException() {
    DatasetDetailResponse source = createTestDatasetWithData("Clone Dup Src", "clone_dup_src");

    CloneDatasetRequest clone1 =
        new CloneDatasetRequest("Clone Dup Tgt", "clone_dup_tgt", null, false, false);
    datasetService.cloneDataset(source.id(), clone1, testUserId);

    CloneDatasetRequest clone2 =
        new CloneDatasetRequest("Clone Dup Tgt", "clone_dup_tgt2", null, false, false);
    assertThatThrownBy(() -> datasetService.cloneDataset(source.id(), clone2, testUserId))
        .isInstanceOf(DuplicateDatasetNameException.class);
  }

  @Test
  void cloneDataset_nonExistentSource_throwsNotFound() {
    CloneDatasetRequest cloneRequest =
        new CloneDatasetRequest("No Source Clone", "no_source_clone", null, false, false);

    assertThatThrownBy(() -> datasetService.cloneDataset(999999L, cloneRequest, testUserId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // =========================================================================
  // 2-4. Existing untested methods
  // =========================================================================

  @Test
  void getDatasetById_success() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse created =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "GetById Test", "getbyid_test", "desc", null, "TABLE", "SOURCE", columns, null),
            testUserId);

    DatasetDetailResponse found = datasetService.getDatasetById(created.id());

    assertThat(found.id()).isEqualTo(created.id());
    assertThat(found.name()).isEqualTo("GetById Test");
    assertThat(found.description()).isEqualTo("desc");
  }

  @Test
  void getDatasetById_notFound_throwsException() {
    assertThatThrownBy(() -> datasetService.getDatasetById(999999L))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  @Test
  void deleteColumn_success() {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null),
            new DatasetColumnRequest("col2", "Col2", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "DelCol Test", "delcol_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    Long col2Id =
        dataset.columns().stream()
            .filter(c -> c.columnName().equals("col2"))
            .findFirst()
            .get()
            .id();

    datasetService.deleteColumn(dataset.id(), col2Id);

    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.columns()).hasSize(1);
    assertThat(updated.columns().get(0).columnName()).isEqualTo("col1");
  }

  @Test
  void deleteColumn_lastColumn_throwsException() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("only_col", "Only Col", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "DelLastCol Test", "dellastcol_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    Long onlyColId = dataset.columns().get(0).id();

    assertThatThrownBy(() -> datasetService.deleteColumn(dataset.id(), onlyColId))
        .isInstanceOf(ColumnModificationException.class);
  }

  @Test
  void toggleFavorite_togglesState() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Favorite Test", "favorite_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    FavoriteToggleResponse result1 =
        datasetFavoriteService.toggleFavorite(dataset.id(), testUserId);
    assertThat(result1.favorited()).isTrue();

    FavoriteToggleResponse result2 =
        datasetFavoriteService.toggleFavorite(dataset.id(), testUserId);
    assertThat(result2.favorited()).isFalse();
  }

  @Test
  void addTag_success() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Tag Test", "tag_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    datasetTagService.addTag(dataset.id(), "test-tag", testUserId);

    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.tags()).contains("test-tag");
  }

  @Test
  void addTag_duplicate_throwsException() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "DupTag Test", "duptag_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    datasetTagService.addTag(dataset.id(), "dup-tag", testUserId);

    assertThatThrownBy(() -> datasetTagService.addTag(dataset.id(), "dup-tag", testUserId))
        .isInstanceOf(IllegalStateException.class);
  }

  // =========================================================================
  // 2-5. Batch Row Entry
  // =========================================================================

  @Test
  void addRowsBatch_multipleRows_success() {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null),
            new DatasetColumnRequest("value", "Value", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Batch Test", "batch_test", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);

    List<Map<String, Object>> rows =
        List.of(
            Map.of("name", "Alice", "value", 100),
            Map.of("name", "Bob", "value", 200),
            Map.of("name", "Charlie", "value", 300));

    BatchRowDataResponse response =
        datasetDataService.addRowsBatch(dataset.id(), new BatchRowDataRequest(rows));

    assertThat(response.insertedCount()).isEqualTo(3);

    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.rowCount()).isEqualTo(3);
  }

  @Test
  void addRowsBatch_invalidDataType_throwsException() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("score", "Score", "INTEGER", null, true, false, null));
    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "BatchInvalid Test",
                "batchinvalid_test",
                null,
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    List<Map<String, Object>> rows = List.of(Map.of("score", 100), Map.of("score", "not_a_number"));

    assertThatThrownBy(
            () -> datasetDataService.addRowsBatch(dataset.id(), new BatchRowDataRequest(rows)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void addRowsBatch_nonExistentDataset_throwsNotFound() {
    List<Map<String, Object>> rows = List.of(Map.of("col1", "value"));

    assertThatThrownBy(
            () -> datasetDataService.addRowsBatch(999999L, new BatchRowDataRequest(rows)))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  @Test
  void deleteDataRows_success() {
    DatasetDetailResponse dataset = createTestDatasetWithData("DelRows Test", "delrows_test");

    DataQueryResponse dataResponse = datasetDataService.getDatasetData(dataset.id(), null, 0, 10);
    List<Long> rowIds =
        dataResponse.rows().stream().map(r -> ((Number) r.get("id")).longValue()).toList();

    assertThat(rowIds).isNotEmpty();

    DataDeleteResponse result = datasetDataService.deleteDataRows(dataset.id(), rowIds);
    assertThat(result.deletedCount()).isEqualTo(rowIds.size());

    DatasetDetailResponse updated = datasetService.getDatasetById(dataset.id());
    assertThat(updated.rowCount()).isEqualTo(0);
  }
}
