package com.smartfirehub.dataset.service;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.repository.DatasetCategoryRepository;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetReferenceRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.DatasetTagRepository;
import com.smartfirehub.dataset.search.DatasetEmbeddingService;
import com.smartfirehub.file.repository.FileDatasetConfigRepository;
import com.smartfirehub.file.service.FileObjectStorageService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.user.repository.UserRepository;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

/**
 * FILE 데이터셋 생성 시 물리 테이블/컬럼을 만들지 않고 file_dataset_config 만 저장하는지 검증하는 순수 Mockito 단위 테스트.
 *
 * <p>DatasetService 는 다수 의존성을 갖는 대형 서비스이므로 {@code @InjectMocks} 로 {@code @RequiredArgsConstructor}
 * 생성자를 자동 주입한다. createDataset 은 성공 시 내부적으로 getDatasetById 를 호출해 응답을 재구성하므로, 그 경로가 예외 없이 끝까지 흐르도록
 * datasetRepository.findById / referenceRepository 도 함께 스텁한다.
 */
@ExtendWith(MockitoExtension.class)
class DatasetServiceFileTest {

  @Mock private DatasetRepository datasetRepository;
  @Mock private DatasetColumnRepository columnRepository;
  @Mock private DatasetCategoryRepository categoryRepository;
  @Mock private DataTableService dataTableService;
  @Mock private DataTableRowService dataTableRowService;
  @Mock private UserRepository userRepository;
  @Mock private DatasetTagRepository tagRepository;

  // getDatasetById 의 연결 파이프라인 조회 — 모의 객체가 빈 목록을 돌려준다.
  @Mock private DatasetReferenceRepository referenceRepository;

  @Mock private AuditLogService auditLogService;
  @Mock private DatasetEmbeddingService datasetEmbeddingService;
  @Mock private ApplicationEventPublisher events;
  @Mock private FileDatasetConfigRepository fileDatasetConfigRepository;
  @Mock private FileObjectStorageService fileObjectStorageService;

  private DatasetService datasetService;

  private static final Long DATASET_ID = 100L;
  private static final Long USER_ID = 1L;

  /** 테스트가 세운 테넌트 컨텍스트를 지운다 — 스레드 재사용으로 다른 테스트에 새지 않게. */
  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @BeforeEach
  void setUp() {
    // 이름·테이블명 중복 검사가 테넌트 범위 잠금을 잡는다(WD-540) — 실제 요청처럼 테넌트 컨텍스트를 세운다.
    TenantContext.set(1L);
    // DatasetService 는 @RequiredArgsConstructor 로 생성되므로 실제 생성자 시그니처(필드 선언 순서)와
    // 동일한 순서로 직접 생성한다.
    datasetService =
        new DatasetService(
            datasetRepository,
            columnRepository,
            categoryRepository,
            dataTableService,
            dataTableRowService,
            userRepository,
            tagRepository,
            referenceRepository,
            // 이 테스트는 데이터셋 삭제를 쓰지 않아 삭제 기록(WD-2043)은 호출되지 않는다.
            org.mockito.Mockito.mock(
                com.smartfirehub.securitylevel.repository.DatasetAccessRepository.class),
            auditLogService,
            // 이 테스트는 목록 조회를 쓰지 않아 가드는 호출되지 않는다.
            org.mockito.Mockito.mock(
                com.smartfirehub.securitylevel.access.DatasetAccessGuard.class),
            // 이 테스트는 복제를 쓰지 않아 보안 서비스는 호출되지 않는다.
            org.mockito.Mockito.mock(
                com.smartfirehub.securitylevel.service.DatasetSecurityService.class),
            datasetEmbeddingService,
            events,
            fileDatasetConfigRepository,
            fileObjectStorageService,
            org.mockito.Mockito.mock(com.smartfirehub.dataset.rowsearch.RowSearchIndex.class),
            org.mockito.Mockito.mock(
                com.smartfirehub.dataset.repository.SearchColumnRepository.class),
            org.mockito.Mockito.mock(
                com.smartfirehub.dataset.rowsearch.SearchIndexSettingsService.class),
            // 이 테스트는 필드 이름 변경·삭제를 쓰지 않아 매핑 참조 보호(WD-186)는 호출되지 않는다.
            org.mockito.Mockito.mock(
                com.smartfirehub.mapping.service.MappingReferenceService.class),
            // 이 테스트는 데이터셋 삭제를 쓰지 않아 트리거 감시 목록 정리(WD-221)는 호출되지 않는다.
            org.mockito.Mockito.mock(com.smartfirehub.pipeline.repository.TriggerRepository.class),
            // 이 테스트는 데이터셋 삭제를 쓰지 않아 온톨로지 연결·매핑 정리(WD-1329)는 호출되지 않는다.
            org.mockito.Mockito.mock(
                com.smartfirehub.ontology.repository.DatasetOntologyRepository.class),
            // 이 테스트는 삭제·참조 조회를 쓰지 않아 검수 대기 항목 정리·건수(WD-1819)는 호출되지 않는다.
            org.mockito.Mockito.mock(
                com.smartfirehub.graphreview.repository.ReviewItemRepository.class),
            org.mockito.Mockito.mock(com.smartfirehub.mapping.repository.MappingRepository.class),
            // 이 테스트는 사용처 조회를 쓰지 않아 방언 판정(WD-206)은 호출되지 않는다.
            org.mockito.Mockito.mock(com.smartfirehub.pipeline.service.PipelineDataSchema.class),
            // 이 테스트는 감사 대상 변경(WD-463)을 검증하지 않는다.
            org.mockito.Mockito.mock(DatasetAuditRecorder.class),
            new com.smartfirehub.global.platformdb.postgres.PostgresPlatformDbErrors(),
            // 이 테스트는 구조 변경을 쓰지 않아 구조 잠금(WD-670)은 호출되지 않는다.
            org.mockito.Mockito.mock(DatasetDataWriteLock.class),
            // 이 테스트는 데이터셋 삭제를 쓰지 않아 색인 명시 삭제(ADR 0002 결정 6)는 호출되지 않는다.
            org.mockito.Mockito.mock(com.smartfirehub.vectorstore.DatasetVectorIndex.class),
            org.mockito.Mockito.mock(com.smartfirehub.vectorstore.ChunkVectorIndex.class),
            org.mockito.Mockito.mock(
                com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester.class),
            // 이 테스트는 참조 조회를 쓰지 않아 권한 확인(WD-2081)은 호출되지 않는다.
            org.mockito.Mockito.mock(com.smartfirehub.global.security.PermissionChecker.class));
  }

  @Test
  void createFileDataset_skipsTableCreation_andSavesConfig() {
    // given: storageType=FILE 요청 (bucket/prefix 미지정 → 기본 버킷 + 데이터셋별 격리 프리픽스로 저장되어야 함)
    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "File Dataset",
            "file_dataset",
            "FILE storage dataset",
            null,
            "FILE",
            "SOURCE",
            List.of(),
            null,
            null,
            null);

    DatasetResponse savedDataset =
        new DatasetResponse(
            DATASET_ID,
            "File Dataset",
            "file_dataset",
            "FILE storage dataset",
            null,
            "FILE",
            "SOURCE",
            null,
            false,
            List.of(),
            "NONE",
            null,
            null,
            null,
            null);

    when(datasetRepository.save(request, USER_ID)).thenReturn(savedDataset);
    // createDataset 성공 후 getDatasetById(dataset.id()) 를 호출하므로 조회 경로도 스텁해야 한다.
    when(datasetRepository.findById(eq(DATASET_ID), any())).thenReturn(Optional.of(savedDataset));
    when(fileObjectStorageService.defaultBucket()).thenReturn("default-bucket");

    // when
    DatasetDetailResponse response = datasetService.createDataset(request, USER_ID);

    // then: 물리 테이블/컬럼 미생성
    verify(dataTableService, never()).createTable(anyString(), any());
    verify(columnRepository, never()).saveBatch(anyLong(), any());
    // then: file_dataset_config 저장 (기본 버킷 사용, 빈 프리픽스 대신 "datasets/<id>/" 격리 프리픽스)
    // 빈 프리픽스("")는 컨트롤러의 key.startsWith(prefix) 격리를 무력화하므로 반드시 고유 프리픽스여야 한다.
    verify(fileDatasetConfigRepository).save(eq(DATASET_ID), anyString(), anyString());
    verify(fileDatasetConfigRepository)
        .save(DATASET_ID, "default-bucket", "datasets/" + DATASET_ID + "/");

    org.assertj.core.api.Assertions.assertThat(response.storageType()).isEqualTo("FILE");
  }

  @Test
  void createFileDataset_withClientPrefix_isRejectedBeforeAnythingIsSaved() {
    // given: 클라이언트가 프리픽스를 지정한 FILE 요청 — 숨김·타 테넌트 데이터셋의 "datasets/<id>/" 를 덮을 수 있으므로 거부해야 한다(최종 리뷰
    // C1).
    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "Alias File Dataset",
            "alias_file_dataset",
            "FILE storage dataset aliasing another dataset prefix",
            null,
            "FILE",
            "SOURCE",
            List.of(),
            null,
            null,
            "datasets/7/");

    // when / then: 400 FILE_PREFIX_NOT_ALLOWED, 데이터셋·config 모두 저장되지 않는다(부분 생성 없음).
    org.assertj.core.api.Assertions.assertThatThrownBy(
            () -> datasetService.createDataset(request, USER_ID))
        .isInstanceOf(com.smartfirehub.global.exception.CodedApiException.class)
        .satisfies(
            e -> {
              var coded = (com.smartfirehub.global.exception.CodedApiException) e;
              org.assertj.core.api.Assertions.assertThat(coded.code())
                  .isEqualTo("FILE_PREFIX_NOT_ALLOWED");
              org.assertj.core.api.Assertions.assertThat(coded.status().value()).isEqualTo(400);
            });
    verify(datasetRepository, never()).save(any(), anyLong());
    verify(fileDatasetConfigRepository, never()).save(anyLong(), anyString(), anyString());
  }

  @Test
  void createFileDataset_withExplicitBucket_keepsBucket_andUsesServerPrefix() {
    // given: 버킷만 지정하고 프리픽스는 빈 문자열(웹이 빈 입력을 보내던 형태) — 빈 값은 "지정 안 함"으로 보고 서버 프리픽스를 쓴다.
    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "Equip File Dataset",
            "equip_file_dataset",
            "FILE storage dataset with explicit bucket",
            null,
            "FILE",
            "SOURCE",
            List.of(),
            null,
            "custom-bucket",
            "  ");

    DatasetResponse savedDataset =
        new DatasetResponse(
            DATASET_ID,
            "Equip File Dataset",
            "equip_file_dataset",
            "FILE storage dataset with explicit bucket",
            null,
            "FILE",
            "SOURCE",
            null,
            false,
            List.of(),
            "NONE",
            null,
            null,
            null,
            null);

    when(datasetRepository.save(request, USER_ID)).thenReturn(savedDataset);
    when(datasetRepository.findById(eq(DATASET_ID), any())).thenReturn(Optional.of(savedDataset));

    // when
    datasetService.createDataset(request, USER_ID);

    // then: 지정 버킷은 그대로(기본 버킷 미조회), 프리픽스는 서버가 만든 "datasets/<id>/".
    verify(fileObjectStorageService, never()).defaultBucket();
    verify(fileDatasetConfigRepository)
        .save(DATASET_ID, "custom-bucket", "datasets/" + DATASET_ID + "/");
  }

  @Test
  void createFileDataset_withNullColumns_doesNotThrow_andSavesConfig() {
    // given: columns == null 인 FILE 요청 (d2a4f266 에서 고친 NPE 회귀 방지용).
    // createDataset 은 storageType 분기 이전에 request.columns() 를 순회했었는데,
    // FILE 요청은 columns 가 null 로 넘어올 수 있어 NPE 가 발생했다.
    // 이 테스트는 columns != null ? ... : List.of() 정규화 가드가 되돌려지면 실패해야 한다.
    CreateDatasetRequest request =
        new CreateDatasetRequest(
            "Null Columns File Dataset",
            "null_columns_file_dataset",
            "FILE storage dataset with null columns",
            null,
            "FILE",
            "SOURCE",
            null,
            null,
            null,
            null);

    DatasetResponse savedDataset =
        new DatasetResponse(
            DATASET_ID,
            "Null Columns File Dataset",
            "null_columns_file_dataset",
            "FILE storage dataset with null columns",
            null,
            "FILE",
            "SOURCE",
            null,
            false,
            List.of(),
            "NONE",
            null,
            null,
            null,
            null);

    when(datasetRepository.save(request, USER_ID)).thenReturn(savedDataset);
    when(datasetRepository.findById(eq(DATASET_ID), any())).thenReturn(Optional.of(savedDataset));
    when(fileObjectStorageService.defaultBucket()).thenReturn("default-bucket");

    // when: columns 가 null 이어도 예외 없이 생성되어야 한다.
    DatasetDetailResponse response = datasetService.createDataset(request, USER_ID);

    // then: 물리 테이블/컬럼 미생성 + file_dataset_config 저장
    verify(dataTableService, never()).createTable(anyString(), any());
    verify(columnRepository, never()).saveBatch(anyLong(), any());
    verify(fileDatasetConfigRepository)
        .save(DATASET_ID, "default-bucket", "datasets/" + DATASET_ID + "/");

    org.assertj.core.api.Assertions.assertThat(response.storageType()).isEqualTo("FILE");
  }
}
