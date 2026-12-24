package com.smartfirehub.dataset.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;

import com.smartfirehub.dataset.dto.*;
import com.smartfirehub.dataset.exception.CategoryNotFoundException;
import com.smartfirehub.dataset.exception.ColumnModificationException;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.exception.DuplicateDatasetNameException;
import com.smartfirehub.dataset.repository.DatasetSort;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TestUsers;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;

/**
 * DatasetService 추가 통합 테스트. updateStatus, getDatasets(확장 시그니처), updateColumn, createDataset 엣지 케이스
 * 등 미커버 분기 포함.
 */
@Transactional
class DatasetServiceExtTest extends IntegrationTestBase {

  @Autowired private DatasetService datasetService;
  @Autowired private DatasetFavoriteService datasetFavoriteService;
  @Autowired private DSLContext dsl;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  @Autowired private PasswordEncoder encoder;

  private Long testUserId;
  private Long testCategoryId;

  @BeforeEach
  void setUp() {
    testUserId =
        TestUsers.createMember(
                dsl,
                fixtureTransactionTemplate,
                encoder,
                "ext_testuser",
                "ext_test@example.com",
                "Password123",
                "Ext Test User",
                DEFAULT_TEST_TENANT_ID)
            .id();

    testCategoryId =
        dsl.insertInto(DATASET_CATEGORY)
            .set(DATASET_CATEGORY.NAME, "Ext Test Category")
            .set(DATASET_CATEGORY.DESCRIPTION, "Ext Test Description")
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

  // =========================================================================
  // 헬퍼
  // =========================================================================

  private DatasetDetailResponse createSimpleDataset(String name, String tableName) {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    return datasetService.createDataset(
        new CreateDatasetRequest(name, tableName, null, null, "TABLE", "SOURCE", columns, null),
        testUserId);
  }

  private DatasetDetailResponse createDatasetWithColumns(
      String name, String tableName, List<DatasetColumnRequest> columns) {
    return datasetService.createDataset(
        new CreateDatasetRequest(name, tableName, null, null, "TABLE", "SOURCE", columns, null),
        testUserId);
  }

  // =========================================================================
  // createDataset — 엣지 케이스
  // =========================================================================

  @Test
  void createDataset_nullablePrimaryKey_throwsException() {
    // PK 컬럼은 nullable 불가. 컬럼명은 예약어(id)가 아니어야 한다 — 예약어 검사가 카탈로그 저장 전에 먼저 걸리므로(WD-95) 이 테스트가 보려는
    // nullable PK 검사까지 가지 못한다.
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest(
                "pk_id", "ID", "INTEGER", null, true /* nullable */, false, null, true /* isPK */));

    assertThatThrownBy(
            () ->
                datasetService.createDataset(
                    new CreateDatasetRequest(
                        "NullPK", "null_pk", null, null, "TABLE", "SOURCE", columns, null),
                    testUserId))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessage("기본 키 필드는 NULL 을 허용할 수 없습니다: pk_id");
  }

  @Test
  void createDataset_invalidCategoryId_throwsCategoryNotFound() {
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    assertThatThrownBy(
            () ->
                datasetService.createDataset(
                    new CreateDatasetRequest(
                        "BadCat", "bad_cat", null, 999999L, "TABLE", "SOURCE", columns, null),
                    testUserId))
        .isInstanceOf(CategoryNotFoundException.class);
  }

  @Test
  void createDataset_duplicateTableName_throwsException() {
    createSimpleDataset("DupTable1", "dup_table_ext");

    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));
    assertThatThrownBy(
            () ->
                datasetService.createDataset(
                    new CreateDatasetRequest(
                        "DupTable2", "dup_table_ext", null, null, "TABLE", "SOURCE", columns, null),
                    testUserId))
        .isInstanceOf(DuplicateDatasetNameException.class);
  }

  // =========================================================================
  // getDatasets — 확장 시그니처 (userId, status, favoriteOnly)
  // =========================================================================

  @Test
  void getDatasets_withStatus_filtersCorrectly() {
    DatasetDetailResponse ds = createSimpleDataset("StatusFilter", "status_filter_ext");
    datasetService.updateStatus(ds.id(), new UpdateStatusRequest("CERTIFIED", "ok"), testUserId);

    PageResponse<DatasetResponse> certified =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            null,
            0,
            10,
            testUserId,
            "CERTIFIED",
            false,
            null,
            DatasetSort.DEFAULT);
    PageResponse<DatasetResponse> deprecated =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            null,
            0,
            10,
            testUserId,
            "DEPRECATED",
            false,
            null,
            DatasetSort.DEFAULT);

    List<Long> certIds = certified.content().stream().map(DatasetResponse::id).toList();
    assertThat(certIds).contains(ds.id());

    List<Long> depIds = deprecated.content().stream().map(DatasetResponse::id).toList();
    assertThat(depIds).doesNotContain(ds.id());
  }

  @Test
  void getDatasets_favoriteOnly_returnsOnlyFavorites() {
    DatasetDetailResponse fav = createSimpleDataset("FavDS", "fav_ds_ext");
    createSimpleDataset("NonFavDS", "non_fav_ds_ext");

    datasetFavoriteService.toggleFavorite(fav.id(), testUserId);

    PageResponse<DatasetResponse> result =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            null,
            0,
            10,
            testUserId,
            null,
            true,
            null,
            DatasetSort.DEFAULT);

    List<Long> ids = result.content().stream().map(DatasetResponse::id).toList();
    assertThat(ids).contains(fav.id());
  }

  @Test
  void getDatasets_searchByName_returnsMatchingDatasets() {
    createSimpleDataset("SearchMeExt", "search_me_ext");
    createSimpleDataset("IgnoreMeExt", "ignore_me_ext");

    PageResponse<DatasetResponse> result =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            "SearchMeExt",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);

    assertThat(result.content()).hasSize(1);
    assertThat(result.content().get(0).name()).isEqualTo("SearchMeExt");
  }

  /**
   * WD-754: 출처가 섞인 목록에서 임시(TEMP) 데이터셋은 기본으로 숨고 건수(totalElements)·쪽 수도 숨긴 결과 기준이다. includeTemp=true
   * 면 모두, 출처 TEMP 를 직접 고르면 includeTemp 와 상관없이 TEMP 만, 다른 출처 + includeTemp=true 는 그 출처만 보인다.
   */
  @Test
  void getDatasets_tempHiddenByDefault_andShownWhenIncludedOrChosen() {
    Long source = createSimpleDataset("wd754 source", "wd754_source_ext").id();
    Long derived = createSimpleDataset("wd754 derived", "wd754_derived_ext").id();
    Long temp = createSimpleDataset("wd754 temp", "wd754_temp_ext").id();
    // 출처는 생성 API 로 TEMP 를 만들 수 없어(파이프라인 러너 예약) 행을 직접 바꾼다.
    dsl.update(DATASET).set(DATASET.ORIGIN_TYPE, "DERIVED").where(DATASET.ID.eq(derived)).execute();
    dsl.update(DATASET).set(DATASET.ORIGIN_TYPE, "TEMP").where(DATASET.ID.eq(temp)).execute();

    // 기본: TEMP 없음, 건수도 TEMP 를 뺀 수.
    PageResponse<DatasetResponse> hidden =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            "wd754",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);
    assertThat(hidden.content()).extracting(DatasetResponse::id).containsExactly(source, derived);
    assertThat(hidden.totalElements()).isEqualTo(2);
    assertThat(hidden.totalPages()).isEqualTo(1);

    // includeTemp=true: 모두.
    PageResponse<DatasetResponse> all =
        datasetService.getDatasets(
            null,
            null,
            null,
            true,
            "wd754",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);
    assertThat(all.content())
        .extracting(DatasetResponse::id)
        .containsExactly(source, derived, temp);
    assertThat(all.totalElements()).isEqualTo(3);

    // originType=TEMP(includeTemp 없이): TEMP 만 — 빈 결과가 아니다.
    PageResponse<DatasetResponse> onlyTemp =
        datasetService.getDatasets(
            null,
            null,
            "TEMP",
            false,
            "wd754",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);
    assertThat(onlyTemp.content()).extracting(DatasetResponse::id).containsExactly(temp);
    assertThat(onlyTemp.totalElements()).isEqualTo(1);

    // originType=SOURCE + includeTemp=true: SOURCE 만.
    PageResponse<DatasetResponse> onlySource =
        datasetService.getDatasets(
            null,
            null,
            "SOURCE",
            true,
            "wd754",
            0,
            10,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);
    assertThat(onlySource.content()).extracting(DatasetResponse::id).containsExactly(source);
    assertThat(onlySource.totalElements()).isEqualTo(1);

    // 쪽 나눔도 숨긴 결과 기준 — 크기 1 이면 2쪽이고 두 번째 쪽은 DERIVED 다.
    PageResponse<DatasetResponse> secondPage =
        datasetService.getDatasets(
            null,
            null,
            null,
            false,
            "wd754",
            1,
            1,
            testUserId,
            null,
            false,
            null,
            DatasetSort.DEFAULT);
    assertThat(secondPage.content()).extracting(DatasetResponse::id).containsExactly(derived);
    assertThat(secondPage.totalPages()).isEqualTo(2);
  }

  // =========================================================================
  // updateStatus
  // =========================================================================

  @Test
  void updateStatus_certified_success() {
    DatasetDetailResponse ds = createSimpleDataset("StatusDS", "status_ds_ext");

    DatasetDetailResponse updated =
        datasetService.updateStatus(
            ds.id(), new UpdateStatusRequest("CERTIFIED", "Verified"), testUserId);

    assertThat(updated.status()).isEqualTo("CERTIFIED");
    assertThat(updated.statusNote()).isEqualTo("Verified");
  }

  @Test
  void updateStatus_deprecated_success() {
    DatasetDetailResponse ds = createSimpleDataset("DeprecatedDS", "deprecated_ds_ext");

    DatasetDetailResponse updated =
        datasetService.updateStatus(
            ds.id(), new UpdateStatusRequest("DEPRECATED", "Old data"), testUserId);

    assertThat(updated.status()).isEqualTo("DEPRECATED");
  }

  @Test
  void updateStatus_none_resetsStatus() {
    DatasetDetailResponse ds = createSimpleDataset("ResetStatus", "reset_status_ext");
    datasetService.updateStatus(ds.id(), new UpdateStatusRequest("CERTIFIED", "cert"), testUserId);

    DatasetDetailResponse reset =
        datasetService.updateStatus(ds.id(), new UpdateStatusRequest("NONE", null), testUserId);

    assertThat(reset.status()).isEqualTo("NONE");
  }

  @Test
  void updateStatus_invalidStatus_throwsException() {
    DatasetDetailResponse ds = createSimpleDataset("InvalidStatus", "invalid_status_ext");

    assertThatThrownBy(
            () ->
                datasetService.updateStatus(
                    ds.id(), new UpdateStatusRequest("INVALID", null), testUserId))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void updateStatus_nonExistentDataset_throwsNotFound() {
    assertThatThrownBy(
            () ->
                datasetService.updateStatus(
                    999999L, new UpdateStatusRequest("CERTIFIED", null), testUserId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // =========================================================================
  // updateStatus — 편집 충돌 (WD-1914)
  // =========================================================================

  private static final String STATUS_CONFLICT =
      "이 데이터셋의 상태나 노트가 다른 곳에서 변경되었습니다. 바뀐 내용을 확인한 뒤 다시 저장하세요.";

  // 읽었던 상태·노트(expected)를 함께 싣는 저장 요청을 만든다.
  private static UpdateStatusRequest statusRequest(
      String status, String note, String expectedStatus, String expectedNote) {
    return new UpdateStatusRequest(
        status, note, new UpdateStatusRequest.Expected(expectedStatus, expectedNote));
  }

  // 남이 인증한 뒤, 한 번도 안 바뀐 상태를 보던 옛 화면이 저장하면 거절하고 남의 값을 남긴다.
  @Test
  void updateStatus_staleExpected_rejectsAndKeeps() {
    DatasetDetailResponse ds = createSimpleDataset("StaleStatus", "stale_status_ext");
    datasetService.updateStatus(ds.id(), new UpdateStatusRequest("CERTIFIED", "a"), testUserId);

    assertThatThrownBy(
            () ->
                datasetService.updateStatus(
                    ds.id(), statusRequest("NONE", "내 노트", "NONE", null), testUserId))
        .isInstanceOf(EditConflictException.class)
        .hasMessage(STATUS_CONFLICT);

    DatasetDetailResponse current = datasetService.getDatasetById(ds.id(), testUserId);
    assertThat(current.status()).isEqualTo("CERTIFIED");
    assertThat(current.statusNote()).isEqualTo("a");
  }

  // 응답만 잃고 다시 누른 저장 — 지금 값이 저장하려는 값과 같으면 옛 기준이어도 받는다.
  @Test
  void updateStatus_staleExpectedSameValue_accepts() {
    DatasetDetailResponse ds = createSimpleDataset("StaleSame", "stale_same_ext");
    datasetService.updateStatus(ds.id(), new UpdateStatusRequest("CERTIFIED", "a"), testUserId);

    assertThat(
            datasetService
                .updateStatus(ds.id(), statusRequest("CERTIFIED", "a", "NONE", null), testUserId)
                .statusNote())
        .isEqualTo("a");
  }

  // 상태가 같아도 노트만 남이 바꿨으면 거절한다.
  @Test
  void updateStatus_staleNoteOnly_rejects() {
    DatasetDetailResponse ds = createSimpleDataset("StaleNote", "stale_note_ext");
    datasetService.updateStatus(ds.id(), new UpdateStatusRequest("CERTIFIED", "a"), testUserId);

    assertThatThrownBy(
            () ->
                datasetService.updateStatus(
                    ds.id(), statusRequest("CERTIFIED", "내 노트", "CERTIFIED", "옛 노트"), testUserId))
        .isInstanceOf(EditConflictException.class);
  }

  // null 과 빈 노트는 같은 값이고, 기본 정보 수정은 상태 저장을 막지 않는다.
  @Test
  void updateStatus_matchingExpected_saves() {
    DatasetDetailResponse ds = createSimpleDataset("MatchStatus", "match_status_ext");

    DatasetDetailResponse first =
        datasetService.updateStatus(
            ds.id(), statusRequest("CERTIFIED", "a", "NONE", ""), testUserId);
    assertThat(first.status()).isEqualTo("CERTIFIED");

    datasetService.updateDataset(
        ds.id(), new UpdateDatasetRequest("MatchStatus", "새 설명", null), testUserId);

    DatasetDetailResponse second =
        datasetService.updateStatus(
            ds.id(), statusRequest("DEPRECATED", "b", "CERTIFIED", "a"), testUserId);
    assertThat(second.status()).isEqualTo("DEPRECATED");
    assertThat(second.statusNote()).isEqualTo("b");
  }

  // expected 가 없는 요청(기준을 보내지 않는 호출부)은 비교 없이 저장한다.
  @Test
  void updateStatus_withoutExpected_overwrites() {
    DatasetDetailResponse ds = createSimpleDataset("NoExpected", "no_expected_ext");
    datasetService.updateStatus(ds.id(), new UpdateStatusRequest("CERTIFIED", "a"), testUserId);

    DatasetDetailResponse overwritten =
        datasetService.updateStatus(ds.id(), new UpdateStatusRequest("NONE", "b"), testUserId);

    assertThat(overwritten.status()).isEqualTo("NONE");
    assertThat(overwritten.statusNote()).isEqualTo("b");
  }

  // =========================================================================
  // updateColumn — 엣지 케이스 (displayName/description 변경 = 항상 허용)
  // =========================================================================

  @Test
  void updateColumn_displayName_success() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "UpdateColDisplay",
            "update_col_display_ext",
            List.of(
                new DatasetColumnRequest(
                    "col1", "Original Name", "TEXT", null, true, false, null)));

    Long colId = ds.columns().get(0).id();

    datasetService.updateColumn(
        ds.id(),
        colId,
        new UpdateColumnRequest(null, "New Display Name", null, null, null, false, null, null));

    DatasetDetailResponse updated = datasetService.getDatasetById(ds.id());
    assertThat(updated.columns().get(0).displayName()).isEqualTo("New Display Name");
  }

  @Test
  void updateColumn_addIndex_success() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "UpdateColIndex",
            "update_col_index_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));

    Long colId = ds.columns().get(0).id();

    // 데이터 없을 때 인덱스 추가 성공
    datasetService.updateColumn(
        ds.id(),
        colId,
        new UpdateColumnRequest(null, null, null, null, null, true /* isIndexed */, null, null));

    DatasetDetailResponse updated = datasetService.getDatasetById(ds.id());
    assertThat(updated.columns().get(0).isIndexed()).isTrue();
  }

  @Test
  void updateColumn_nonExistentDataset_throwsNotFound() {
    assertThatThrownBy(
            () ->
                datasetService.updateColumn(
                    999999L,
                    1L,
                    new UpdateColumnRequest(null, "Name", null, null, null, false, null, null)))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  @Test
  void updateColumn_invalidDataType_throwsException() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "BadTypeDS",
            "bad_type_ds_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));

    Long colId = ds.columns().get(0).id();

    assertThatThrownBy(
            () ->
                datasetService.updateColumn(
                    ds.id(),
                    colId,
                    new UpdateColumnRequest(
                        null, null, "INVALID_TYPE", null, null, null, null, null)))
        // WD-636: 생성·추가와 같은 정준 타입 검사·예외(IllegalArgumentException, HTTP 400 그대로)·문구를 쓴다.
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("알 수 없는 데이터 타입입니다: INVALID_TYPE");
  }

  // =========================================================================
  // getReferences
  // =========================================================================

  @Test
  void getReferences_existingDataset_returnsResponse() {
    DatasetDetailResponse ds = createSimpleDataset("RefTestDS", "ref_test_ds_ext");

    DatasetReferencesResponse refs = datasetService.getReferences(ds.id(), testUserId);

    assertThat(refs).isNotNull();
    assertThat(refs.datasetId()).isEqualTo(ds.id());
    assertThat(refs.pipelines()).isNotNull();
    assertThat(refs.dashboards()).isNotNull();
  }

  @Test
  void getReferences_nonExistentDataset_throwsNotFound() {
    assertThatThrownBy(() -> datasetService.getReferences(999999L, testUserId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // =========================================================================
  // updateDataset — 잘못된 categoryId
  // =========================================================================

  @Test
  void updateDataset_invalidCategoryId_throwsCategoryNotFound() {
    DatasetDetailResponse ds = createSimpleDataset("UpdateCatBad", "update_cat_bad_ext");

    assertThatThrownBy(
            () ->
                datasetService.updateDataset(
                    ds.id(), new UpdateDatasetRequest("NewName", null, 999999L), testUserId))
        .isInstanceOf(CategoryNotFoundException.class);
  }

  @Test
  void updateDataset_nonExistentDataset_throwsNotFound() {
    assertThatThrownBy(
            () ->
                datasetService.updateDataset(
                    999999L, new UpdateDatasetRequest("X", null, null), testUserId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // =========================================================================
  // addColumn — 데이터 있을 때 제약 검증
  // =========================================================================

  @Test
  void addColumn_nonNullableToDatasetWithData_throwsException() {
    // 데이터가 있는 데이터셋에 NOT NULL 컬럼 추가 시 예외
    DatasetDetailResponse ds = createSimpleDataset("AddColNonNull", "add_col_non_null_ext");
    // 데이터 삽입
    dataDsl.execute("INSERT INTO data.add_col_non_null_ext (col1) VALUES ('x')");

    assertThatThrownBy(
            () ->
                datasetService.addColumn(
                    ds.id(),
                    new AddColumnRequest(
                        "new_col", "New Col", "TEXT", null, false /* not nullable */, false, null)))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessageContaining("데이터가 있는 데이터셋에는 NULL 허용을 끈 필드를 추가할 수 없습니다");
  }

  @Test
  void addColumn_primaryKeyToDatasetWithData_throwsException() {
    // 데이터가 있는 데이터셋에 PK 컬럼 추가 시 예외
    DatasetDetailResponse ds = createSimpleDataset("AddColPKData", "add_col_pk_data_ext");
    dataDsl.execute("INSERT INTO data.add_col_pk_data_ext (col1) VALUES ('x')");

    assertThatThrownBy(
            () ->
                datasetService.addColumn(
                    ds.id(),
                    new AddColumnRequest(
                        "pk_col", "PK Col", "TEXT", null, true, false, null, true /* isPK */)))
        .isInstanceOf(ColumnModificationException.class);
  }

  @Test
  void addColumn_nullablePrimaryKey_throwsException() {
    // nullable PK 컬럼 추가 시 예외 (데이터 없어도)
    DatasetDetailResponse ds = createSimpleDataset("AddColNullPK", "add_col_null_pk_ext");

    assertThatThrownBy(
            () ->
                datasetService.addColumn(
                    ds.id(),
                    new AddColumnRequest(
                        "pk_col",
                        "PK Col",
                        "TEXT",
                        null,
                        true /* nullable */,
                        false,
                        null,
                        true /* isPK */)))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessage("기본 키 필드는 NULL 을 허용할 수 없습니다: pk_col");
  }

  @Test
  void addColumn_withPrimaryKey_emptyDataset_success() {
    // 데이터 없는 경우 PK not-null 컬럼 추가 성공
    DatasetDetailResponse ds = createSimpleDataset("AddColPKOk", "add_col_pk_ok_ext");

    DatasetColumnResponse col =
        datasetService.addColumn(
            ds.id(),
            new AddColumnRequest(
                "pk_col",
                "PK Col",
                "TEXT",
                null,
                false /* not nullable */,
                false,
                null,
                true /* isPK */));

    assertThat(col).isNotNull();
    assertThat(col.isPrimaryKey()).isTrue();
  }

  // =========================================================================
  // updateColumn — 데이터 있을 때 rename/type-change 제약
  // =========================================================================

  @Test
  void updateColumn_renameWithData_throwsException() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "RenameWithData",
            "rename_with_data_ext",
            List.of(new DatasetColumnRequest("old_name", "Old", "TEXT", null, true, false, null)));
    dataDsl.execute("INSERT INTO data.rename_with_data_ext (old_name) VALUES ('x')");
    Long colId = ds.columns().get(0).id();

    assertThatThrownBy(
            () ->
                datasetService.updateColumn(
                    ds.id(),
                    colId,
                    new UpdateColumnRequest("new_name", null, null, null, null, false, null, null)))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessage("데이터가 있는 데이터셋에서는 필드명을 바꿀 수 없습니다.");
  }

  @Test
  void updateColumn_changeTypeWithData_throwsException() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "TypeChangeWithData",
            "type_change_with_data_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));
    dataDsl.execute("INSERT INTO data.type_change_with_data_ext (col1) VALUES ('x')");
    Long colId = ds.columns().get(0).id();

    assertThatThrownBy(
            () ->
                datasetService.updateColumn(
                    ds.id(),
                    colId,
                    new UpdateColumnRequest(null, null, "INTEGER", null, null, false, null, null)))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessage("데이터가 있는 데이터셋에서는 필드의 데이터 타입을 바꿀 수 없습니다.");
  }

  // 데이터 존재 여부와 무관하게 NULL 허용 토글을 허용한다 (#117).
  // NOT NULL 로 조이려는 경우만 컬럼에 NULL 값이 없을 때 성공.
  @Test
  void updateColumn_tightenToNotNull_succeedsWhenNoNullValues() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "TightenNotNullOk",
            "tighten_not_null_ok_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));
    dataDsl.execute("INSERT INTO data.tighten_not_null_ok_ext (col1) VALUES ('x')");
    Long colId = ds.columns().get(0).id();

    datasetService.updateColumn(
        ds.id(), colId, new UpdateColumnRequest(null, null, null, null, false, false, null, null));

    DatasetDetailResponse refreshed = datasetService.getDatasetById(ds.id(), testUserId);
    assertThat(refreshed.columns().get(0).isNullable()).isFalse();
  }

  @Test
  void updateColumn_tightenToNotNull_failsWhenNullExists() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "TightenNotNullFail",
            "tighten_not_null_fail_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));
    dataDsl.execute("INSERT INTO data.tighten_not_null_fail_ext (col1) VALUES (NULL)");
    Long colId = ds.columns().get(0).id();

    assertThatThrownBy(
            () ->
                datasetService.updateColumn(
                    ds.id(),
                    colId,
                    new UpdateColumnRequest(null, null, null, null, false, false, null, null)))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessageContaining("NULL 값이 존재");
  }

  @Test
  void updateColumn_relaxToNullable_succeedsRegardlessOfData() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "RelaxToNullable",
            "relax_to_nullable_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, false, false, null)));
    dataDsl.execute("INSERT INTO data.relax_to_nullable_ext (col1) VALUES ('x')");
    Long colId = ds.columns().get(0).id();

    datasetService.updateColumn(
        ds.id(), colId, new UpdateColumnRequest(null, null, null, null, true, false, null, null));

    DatasetDetailResponse refreshed = datasetService.getDatasetById(ds.id(), testUserId);
    assertThat(refreshed.columns().get(0).isNullable()).isTrue();
  }

  @Test
  void updateColumn_columnNotBelongingToDataset_throwsException() {
    DatasetDetailResponse ds1 =
        createDatasetWithColumns(
            "DS1ForCol",
            "ds1_for_col_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));
    DatasetDetailResponse ds2 =
        createDatasetWithColumns(
            "DS2ForCol",
            "ds2_for_col_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));

    Long col1Id = ds1.columns().get(0).id();

    // ds2의 ID로 ds1의 컬럼을 업데이트 시도
    assertThatThrownBy(
            () ->
                datasetService.updateColumn(
                    ds2.id(),
                    col1Id,
                    new UpdateColumnRequest(null, "New Name", null, null, null, false, null, null)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("이 데이터셋의 필드가 아닙니다");
  }

  // =========================================================================
  // deleteColumn — 컬럼이 다른 데이터셋 소속인 경우
  // =========================================================================

  @Test
  void deleteColumn_columnNotBelongingToDataset_throwsException() {
    DatasetDetailResponse ds1 =
        createDatasetWithColumns(
            "DelColDS1",
            "del_col_ds1_ext",
            List.of(
                new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null),
                new DatasetColumnRequest("col2", "Col2", "TEXT", null, true, false, null)));
    DatasetDetailResponse ds2 =
        createDatasetWithColumns(
            "DelColDS2",
            "del_col_ds2_ext",
            List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null)));

    Long col1Id = ds1.columns().get(0).id();

    assertThatThrownBy(() -> datasetService.deleteColumn(ds2.id(), col1Id))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("이 데이터셋의 필드가 아닙니다");
  }

  // =========================================================================
  // updatePrimaryKeys — 복합 PK 일괄 갱신 (#117)
  // =========================================================================

  @Test
  void updatePrimaryKeys_emptyDataset_setsCompositePk() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "CompositePkEmpty",
            "composite_pk_empty",
            List.of(
                new DatasetColumnRequest("stn_id", "Station", "TEXT", null, false, false, null),
                new DatasetColumnRequest("tm", "Time", "TEXT", null, false, false, null),
                new DatasetColumnRequest("temp", "Temp", "INTEGER", null, true, false, null)));

    Long stnId = ds.columns().get(0).id();
    Long tmId = ds.columns().get(1).id();

    datasetService.updatePrimaryKeys(ds.id(), List.of(stnId, tmId));

    DatasetDetailResponse refreshed = datasetService.getDatasetById(ds.id(), testUserId);
    java.util.Map<Long, Boolean> pk = new java.util.HashMap<>();
    refreshed.columns().forEach(c -> pk.put(c.id(), c.isPrimaryKey()));
    assertThat(pk.get(stnId)).isTrue();
    assertThat(pk.get(tmId)).isTrue();
    assertThat(pk.get(refreshed.columns().get(2).id())).isFalse();
  }

  @Test
  void updatePrimaryKeys_clearAll_unsetsExistingPk() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "ClearPk",
            "clear_pk_ext",
            List.of(
                new DatasetColumnRequest(
                    "code", "Code", "INTEGER", null, false, false, null, true /* PK */),
                new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null)));

    datasetService.updatePrimaryKeys(ds.id(), List.of());

    DatasetDetailResponse refreshed = datasetService.getDatasetById(ds.id(), testUserId);
    refreshed.columns().forEach(c -> assertThat(c.isPrimaryKey()).isFalse());
  }

  @Test
  void updatePrimaryKeys_nullableColumn_throwsException() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "NullablePkBulk",
            "nullable_pk_bulk_ext",
            List.of(
                new DatasetColumnRequest("a", "A", "TEXT", null, true /* nullable */, false, null),
                new DatasetColumnRequest("b", "B", "TEXT", null, false, false, null)));

    Long aId = ds.columns().get(0).id();

    assertThatThrownBy(() -> datasetService.updatePrimaryKeys(ds.id(), List.of(aId)))
        .isInstanceOf(ColumnModificationException.class)
        .hasMessage("기본 키 필드는 NULL 을 허용할 수 없습니다: a");
  }

  @Test
  void updatePrimaryKeys_unknownColumnId_throwsException() {
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "UnknownColPk",
            "unknown_col_pk_ext",
            List.of(new DatasetColumnRequest("a", "A", "TEXT", null, false, false, null)));

    assertThatThrownBy(() -> datasetService.updatePrimaryKeys(ds.id(), List.of(999_999L)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("이 데이터셋에 없는 필드입니다: 999999");
  }

  // =========================================================================
  // 필드명 중복 사전 검사 (WD-99) — 카탈로그 유니크 인덱스의 영어 일반 문구 대신 필드명을 실은 한국어 409
  // =========================================================================

  /** 필드명 중복 409 인지(상태·코드·문구) 한곳에서 확인한다. */
  private static void assertDuplicateColumnName(Throwable e, String columnName) {
    assertThat(e).isInstanceOf(CodedApiException.class);
    CodedApiException coded = (CodedApiException) e;
    assertThat(coded.status()).isEqualTo(HttpStatus.CONFLICT);
    assertThat(coded.code()).isEqualTo(DatasetService.COLUMN_NAME_DUPLICATE_CODE);
    assertThat(coded.getMessage()).isEqualTo("이미 있는 필드명입니다: " + columnName);
  }

  @Test
  void addColumn_existingName_rejectedBeforeCatalogSave() {
    // 빈 데이터셋 + NULL 허용 — 데이터 유무·NOT NULL 검사가 먼저 걸리지 않게 해 중복 검사만 본다.
    DatasetDetailResponse ds = createSimpleDataset("AddColDup", "add_col_dup_ext");

    Throwable thrown =
        catchThrowable(
            () ->
                datasetService.addColumn(
                    ds.id(), new AddColumnRequest("col1", "Dup", "TEXT", null, true, false, null)));

    assertDuplicateColumnName(thrown, "col1");
    // 카탈로그에 두 번째 col1 이 생기지 않았다.
    assertThat(
            dsl.fetchCount(
                DATASET_COLUMN,
                DATASET_COLUMN.DATASET_ID.eq(ds.id()).and(DATASET_COLUMN.COLUMN_NAME.eq("col1"))))
        .isEqualTo(1);
  }

  @Test
  void createDataset_duplicateColumnNamesInRequest_rejectedBeforeSave() {
    List<DatasetColumnRequest> columns =
        List.of(
            new DatasetColumnRequest("code", "Code 1", "TEXT", null, true, false, null),
            new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null),
            new DatasetColumnRequest("code", "Code 2", "INTEGER", null, true, false, null));

    Throwable thrown =
        catchThrowable(
            () ->
                datasetService.createDataset(
                    new CreateDatasetRequest(
                        "DupCols", "dup_cols_ext", null, null, "TABLE", "SOURCE", columns, null),
                    testUserId));

    assertDuplicateColumnName(thrown, "code");
    // 데이터셋 카탈로그 행이 남지 않았다(저장 전에 거부).
    assertThat(dsl.fetchCount(DATASET, DATASET.TABLE_NAME.eq("dup_cols_ext"))).isZero();
  }

  @Test
  void updateColumn_renameToOtherExistingName_rejectedBeforeDdl() {
    // 빈 데이터셋 — 「데이터가 있으면 이름 변경 불가」가 먼저 걸리지 않게 한다.
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "RenameDup",
            "rename_dup_ext",
            List.of(
                new DatasetColumnRequest("title", "Title", "TEXT", null, true, false, null),
                new DatasetColumnRequest("body", "Body", "TEXT", null, true, false, null)));
    Long bodyId = ds.columns().get(1).id();

    Throwable thrown =
        catchThrowable(
            () ->
                datasetService.updateColumn(
                    ds.id(),
                    bodyId,
                    new UpdateColumnRequest("title", null, null, null, null, false, null, null)));

    assertDuplicateColumnName(thrown, "title");
    assertThat(
            dsl.select(DATASET_COLUMN.COLUMN_NAME)
                .from(DATASET_COLUMN)
                .where(DATASET_COLUMN.ID.eq(bodyId))
                .fetchOne(DATASET_COLUMN.COLUMN_NAME))
        .isEqualTo("body");
  }

  @Test
  void updateColumn_keepOwnName_isNotADuplicate() {
    // 자기 이름을 그대로 보내는 수정(표시명만 변경)은 중복이 아니다 — 자기 자신을 빼고 비교하는지 고정한다.
    DatasetDetailResponse ds =
        createDatasetWithColumns(
            "RenameSelf",
            "rename_self_ext",
            List.of(new DatasetColumnRequest("title", "Title", "TEXT", null, true, false, null)));
    Long titleId = ds.columns().get(0).id();

    datasetService.updateColumn(
        ds.id(),
        titleId,
        new UpdateColumnRequest("title", "새 표시명", null, null, null, false, null, null));

    assertThat(datasetService.getDatasetById(ds.id(), testUserId).columns().get(0).displayName())
        .isEqualTo("새 표시명");
  }
}
