package com.smartfirehub.dataset.service;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.dataset.dto.AddColumnRequest;
import com.smartfirehub.dataset.dto.CloneDatasetRequest;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.DatasetColumnSnapshot;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.dto.DatasetReferencesResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.dto.ReorderColumnsRequest;
import com.smartfirehub.dataset.dto.UpdateColumnRequest;
import com.smartfirehub.dataset.dto.UpdateDatasetRequest;
import com.smartfirehub.dataset.dto.UpdateStatusRequest;
import com.smartfirehub.dataset.exception.CategoryNotFoundException;
import com.smartfirehub.dataset.exception.ColumnModificationException;
import com.smartfirehub.dataset.exception.DatasetInUseException;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.exception.DuplicateDatasetNameException;
import com.smartfirehub.dataset.repository.DatasetCategoryRepository;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetReferenceRepository;
import com.smartfirehub.dataset.repository.DatasetReferenceRepository.AnalyticsHit;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.DatasetSort;
import com.smartfirehub.dataset.repository.DatasetTagRepository;
import com.smartfirehub.dataset.repository.DatasetWriteTarget;
import com.smartfirehub.dataset.repository.SearchColumnRepository;
import com.smartfirehub.dataset.rowsearch.IndexRef;
import com.smartfirehub.dataset.rowsearch.RowSearchIndex;
import com.smartfirehub.dataset.rowsearch.SearchConfig;
import com.smartfirehub.dataset.rowsearch.SearchIndexSettingsService;
import com.smartfirehub.dataset.search.DatasetChangedEvent;
import com.smartfirehub.dataset.search.DatasetEmbeddingService;
import com.smartfirehub.dataset.storage.DataTableStore.RebuildBackupState;
import com.smartfirehub.file.repository.FileDatasetConfigRepository;
import com.smartfirehub.file.service.FileObjectStorageService;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.platformdb.PlatformDbErrors;
import com.smartfirehub.global.security.PermissionChecker;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.graphreview.repository.ReviewItemRepository;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.service.MappingReferenceService;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester;
import com.smartfirehub.pipeline.repository.TriggerRepository;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository;
import com.smartfirehub.securitylevel.service.DatasetSecurityService;
import com.smartfirehub.user.repository.UserRepository;
import com.smartfirehub.vectorstore.ChunkVectorIndex;
import com.smartfirehub.vectorstore.DatasetVectorIndex;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Slf4j
@Service
@RequiredArgsConstructor
public class DatasetService {

  private static final Set<String> VALID_STATUSES = Set.of("NONE", "CERTIFIED", "DEPRECATED");

  // DOCUMENT 데이터셋은 data.<table> 동적 테이블/컬럼이 없고 데이터가 document_chunk 에 저장된다.
  private static final String DOCUMENT_TYPE = "DOCUMENT";

  // FILE(오브젝트) 데이터셋은 개별 파일이 MinIO 에 저장되고 dataset 은 버킷/프리픽스 매핑만 가지므로
  // data.<table> 동적 테이블/컬럼이 없다.
  private static final String FILE_TYPE = "FILE";

  /** 물리 테이블/컬럼을 갖는 저장 타입인지 여부 (TABLE 만 true, DOCUMENT/FILE 은 false). */
  private static boolean isTableBacked(String storageType) {
    return !DOCUMENT_TYPE.equals(storageType) && !FILE_TYPE.equals(storageType);
  }

  /** FILE 데이터셋 생성 요청에 클라이언트가 프리픽스를 지정했을 때의 오류 코드(400). */
  public static final String FILE_PREFIX_NOT_ALLOWED_CODE = "FILE_PREFIX_NOT_ALLOWED";

  /**
   * 같은 데이터셋에 같은 이름의 필드를 만들거나(추가·생성) 다른 필드 이름으로 바꾸려 할 때의 오류 코드(409, WD-99).
   *
   * <p>사전 검사가 없으면 카탈로그 유니크 인덱스(dataset_id, column_name) 위반이 무결성 처리기의 일반 문구로만 새어 나가 사용자가 어느 필드가 문제인지
   * 알 수 없다. 그래서 카탈로그 저장·DDL 전에 필드명을 실어 거부한다.
   */
  public static final String COLUMN_NAME_DUPLICATE_CODE = "COLUMN_NAME_DUPLICATE";

  /**
   * 카탈로그 dataset_column 의 (dataset_id, column_name) 유니크 제약 이름 — V2 의 이름 없는 {@code UNIQUE
   * (dataset_id, column_name)} 에 PostgreSQL 이 붙인 기본 이름이다(이후 마이그레이션에서 바뀐 적 없음). 사전 검사를 지나 이 제약에
   * 걸리면(동시 추가 등) 쓰기 지점이 이 이름으로 알아보고 같은 409 로 바꾼다({@link #withColumnNameUniqueAs409}). 실제 DB 가 이 이름을
   * 보고하는지는 통합 테스트가 고정한다.
   */
  private static final String COLUMN_NAME_UNIQUE_CONSTRAINT =
      "dataset_column_dataset_id_column_name_key";

  /** 필드명 중복 문구 — 사전 검사는 뒤에 「: 필드명」을 붙이고, 제약 위반 변환은 DB 원문을 쓰지 않으려 이름 없이 쓴다. */
  private static final String COLUMN_NAME_DUPLICATE_MESSAGE = "이미 있는 필드명입니다";

  /** 필드명 중복 409 — 사전 검사(생성·추가·이름 변경)가 같은 코드·문구를 쓰도록 한곳에서 만든다. */
  private static CodedApiException duplicateColumnName(String columnName) {
    return new CodedApiException(
        HttpStatus.CONFLICT,
        COLUMN_NAME_DUPLICATE_CODE,
        COLUMN_NAME_DUPLICATE_MESSAGE + ": " + columnName);
  }

  /**
   * dataset_column 쓰기를 실행하고, 필드명 유니크 제약 위반이면 사전 검사와 같은 코드의 409 로 바꾼다(WD-99) — 보안 등급 이름의 {@code
   * SecurityLevelService.withNameDuplicateAs409} 와 같은 방식.
   *
   * <p>왜: 사전 검사와 쓰기 사이에 같은 이름이 동시에 들어오면 사전 검사는 미커밋 행을 못 봐 통과하고, 쓰기가 유니크 제약에서 끝난다. 그대로 두면 전역 처리기의 일반
   * 중복 문구(코드 없음)가 되어 화면이 필드명 중복 안내를 못 한다. 필드명은 DB 세부 원문에서 꺼내지 않는다(원문 비노출). 다른 제약 위반은 그대로 던진다.
   */
  private <T> T withColumnNameUniqueAs409(Supplier<T> write) {
    try {
      return write.get();
    } catch (DataIntegrityViolationException e) {
      if (platformDbErrors
          .violatedConstraint(e)
          .filter(COLUMN_NAME_UNIQUE_CONSTRAINT::equals)
          .isPresent()) {
        throw new CodedApiException(
            HttpStatus.CONFLICT, COLUMN_NAME_DUPLICATE_CODE, COLUMN_NAME_DUPLICATE_MESSAGE);
      }
      throw e;
    }
  }

  /** 반환값 없는 쓰기용 {@link #withColumnNameUniqueAs409(Supplier)}. */
  private void withColumnNameUniqueAs409(Runnable write) {
    withColumnNameUniqueAs409(
        () -> {
          write.run();
          return null;
        });
  }

  /** 기본 키 필드의 NULL 허용 거부 — 생성·추가·수정·기본 키 일괄 설정이 같은 문구를 쓴다. */
  private static ColumnModificationException primaryKeyNullable(String columnName) {
    return new ColumnModificationException("기본 키 필드는 NULL 을 허용할 수 없습니다: " + columnName);
  }

  /**
   * FILE 데이터셋의 저장 프리픽스 — 항상 서버가 {@code datasets/<데이터셋 id>/} 로 만든다.
   *
   * <p>보안(격리) 목적: 컨트롤러는 오브젝트 키가 {@code cfg.prefix()} 로 시작하는지로 데이터셋 간 접근을 격리한다. 사용자가 프리픽스를 고를 수 있으면
   * 숨김(보안 등급) 데이터셋이나 다른 테넌트 데이터셋의 프리픽스({@code datasets/<그 id>/}, id 는 순번이라 추측 가능)를 덮는 새 데이터셋을 만들어 그
   * 객체 목록·presigned URL 을 받을 수 있다(최종 리뷰 C1). 데이터셋 id 는 전역 유일이므로 이 형태는 테넌트를 넘어서도 겹치지 않고, 끝의 "/" 가
   * {@code datasets/1/} 과 {@code datasets/12/} 의 부분 일치를 막는다.
   */
  private static String serverFilePrefix(long datasetId) {
    return "datasets/" + datasetId + "/";
  }

  private final DatasetRepository datasetRepository;
  private final DatasetColumnRepository columnRepository;
  private final DatasetCategoryRepository categoryRepository;
  private final DataTableService dataTableService;
  private final DataTableRowService dataTableRowService;
  private final UserRepository userRepository;
  private final DatasetTagRepository tagRepository;
  private final DatasetReferenceRepository datasetReferenceRepository;
  private final DatasetAccessRepository datasetAccessRepository;
  private final AuditLogService auditLogService;
  private final DatasetAccessGuard datasetAccessGuard;
  private final DatasetSecurityService datasetSecurityService;
  // 검색 인덱싱: source_text 동기 저장 + 임베딩 비동기 재생성 트리거 (통합 데이터셋 Discovery)
  private final DatasetEmbeddingService datasetEmbeddingService;
  private final ApplicationEventPublisher events;
  // FILE 데이터셋의 MinIO 버킷/프리픽스 매핑 저장소
  private final FileDatasetConfigRepository fileDatasetConfigRepository;
  // FILE 데이터셋 생성 시 bucket 미지정이면 기본 버킷을 조회하기 위해 사용
  private final FileObjectStorageService fileObjectStorageService;
  // 행 검색: 삭제 시 색인 테이블 정리, 검색 대상 필드 타입 변경 차단, 마지막 검색 필드 삭제 시 검색 끄기
  private final RowSearchIndex rowSearchIndex;
  private final SearchColumnRepository searchColumnRepository;
  private final SearchIndexSettingsService searchIndexSettingsService;
  // WD-186: 필드 이름 변경·타입 변경·삭제가 이 데이터셋의 지식그래프 매핑(필드 이름 참조)을 깨지 않게 지킨다.
  private final MappingReferenceService mappingReferenceService;
  // WD-221: 삭제되는 데이터셋을 데이터 변경 트리거의 감시 목록·스냅숏에서 빼고, 감시 대상이 모두 사라진 트리거는 끈다.
  private final TriggerRepository triggerRepository;
  // WD-1329: 데이터셋 삭제가 온톨로지 연결(dataset_ontology)·매핑(dataset_mapping) 행을 같은 트랜잭션에서 함께 지운다.
  private final DatasetOntologyRepository datasetOntologyRepository;
  // WD-1819: 데이터셋 삭제가 AI 검수 대기 항목을 함께 지우고, 삭제 전 참조 응답에 그 건수를 싣는다.
  private final ReviewItemRepository reviewItemRepository;
  private final MappingRepository mappingRepository;

  /** 테넌트 방언(PG/Tibero)별 SQL 파서·데이터 스키마 — 사용처 SQL 대조에 쓴다(WD-206). */
  private final PipelineDataSchema pipelineDataSchema;

  /** 데이터셋 정보·상태·필드 변경 감사 기록(WD-463). */
  private final DatasetAuditRecorder datasetAuditRecorder;

  /** DB 오류 판정 창구 — 필드명 유니크 제약 위반을 벤더 중립으로 알아본다(WD-486). */
  private final PlatformDbErrors platformDbErrors;

  /**
   * 데이터셋 쓰기 잠금 공용 층 — 구조 변경이 데이터셋 행 잠금 바로 뒤에 구조 잠금(WD-670)을 잡고, 러너 TEMP 재생성·되돌리기·버리기·맞춤이 데이터셋 행을
   * 테넌트 동기화 잠금보다 먼저 잡게 한다.
   */
  private final DatasetDataWriteLock writeLock;

  /** 카탈로그 벡터·키워드 색인 포트 — 데이터셋 삭제 때 명시적으로 지운다(ADR 0002 결정 6). */
  private final DatasetVectorIndex datasetVectorIndex;

  /** 문서 청크 색인 포트 — 데이터셋 삭제 때 그 문서들의 청크 색인을 명시적으로 지운다(ADR 0002 결정 6). */
  private final ChunkVectorIndex chunkVectorIndex;

  /** 필드 타입 변경·삭제 뒤 그래프 반영 등록(WD-1833). */
  private final TableGraphSyncRequester tableGraphSync;

  /** 참조 응답에 분석 자산 이름을 실어도 되는 조회자인지 확인한다(WD-2081). */
  private final PermissionChecker permissionChecker;

  /** 파이프라인 전용 출처 필드를 일반 생성 경로에서 보냈을 때의 오류 코드. */
  public static final String ORIGIN_RESERVED_CODE = "DATASET_ORIGIN_RESERVED";

  /**
   * 일반 데이터셋 생성(REST·AI 에이전트 등 모든 비파이프라인 경로).
   *
   * <p>{@code originType=TEMP} 와 {@code sourcePipelineStepId} 는 파이프라인 러너만 쓰는 예약 필드라 여기서 거부한다(400).
   * 이 두 값이 곧 "어느 스텝의 러너 소유 TEMP 인가"의 식별자다 — 스텝 출력 폴백({@code
   * PipelineStepRepository.findByPipelineId}·{@code TempDatasetService.findExistingTempDataset})과
   * 보안 관문({@code PipelineSecurityGate})이 이 값을 믿는다. 사용자가 위조할 수 있으면 남의 파이프라인 스텝 출력을 자기 데이터셋으로 돌려 실행
   * 주체의 입력 행을 받아 갈 수 있다(유출). 러너는 {@link #createPipelineTempDataset} 만 쓴다.
   */
  @Transactional
  public DatasetDetailResponse createDataset(CreateDatasetRequest request, Long userId) {
    if ("TEMP".equalsIgnoreCase(request.originType()) || request.sourcePipelineStepId() != null) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST,
          ORIGIN_RESERVED_CODE,
          "임시(TEMP) 데이터셋과 파이프라인 스텝 연결은 파이프라인 실행만 만들 수 있습니다.");
    }
    return createDatasetInternal(request, userId);
  }

  /** 파이프라인 러너 전용 — 스텝의 러너 소유 TEMP 데이터셋을 만든다(TempDatasetService 만 호출). 예약 필드가 정확히 채워졌는지만 확인한다. */
  @Transactional
  public DatasetDetailResponse createPipelineTempDataset(
      CreateDatasetRequest request, Long userId) {
    if (!"TEMP".equals(request.originType()) || request.sourcePipelineStepId() == null) {
      throw new IllegalArgumentException("파이프라인 TEMP 데이터셋은 originType=TEMP 와 스텝 id 가 필요합니다");
    }
    return createDatasetInternal(request, userId);
  }

  /**
   * 러너 TEMP 재생성의 되돌리기 재료(WD-238) — 옛 테이블을 옮겨 둔 보관본 이름, 재생성 전 컬럼 메타 행 전체, 재생성 전 보안 등급·자동 상향
   * 시각(WD-302). 스텝이 성공하면 {@link #discardPipelineTempBackup}, 실패하면 {@link #restorePipelineTempTable}
   * 에 넘긴다.
   */
  public record PipelineTempRebuild(
      long datasetId,
      String tableName,
      String backupTableName,
      long backupTableOid,
      List<DatasetColumnSnapshot> columnSnapshot,
      Long previousLevelId,
      java.time.LocalDateTime previousAutoRaisedAt) {

    /** 자동 상향 시각이 없던 재생성 — WD-302 이전 호출 형태(테스트 등)를 그대로 둔다. */
    public PipelineTempRebuild(
        long datasetId,
        String tableName,
        String backupTableName,
        long backupTableOid,
        List<DatasetColumnSnapshot> columnSnapshot,
        Long previousLevelId) {
      this(
          datasetId,
          tableName,
          backupTableName,
          backupTableOid,
          columnSnapshot,
          previousLevelId,
          null);
    }
  }

  /**
   * 파이프라인 러너 전용 — 스텝 소유 TEMP 의 물리 테이블과 컬럼을 새 열 구성으로 <b>같은 데이터셋 id 그대로</b> 다시 만든다(WD-222).
   *
   * <p>왜 삭제 후 새로 만들지 않나: (1) 화면 저장으로 {@code pipeline_step.output_dataset_id} 에 TEMP id 가 고정된 스텝은
   * {@link #deleteDataset} 의 출력 참조 거부에 걸려 재생성이 실패하고, (2) id 가 바뀌면 다른 스텝 입력({@code
   * pipeline_step_input}, CASCADE)이 조용히 사라지고 열린 편집기가 없는 id 를 저장하며, (3) 관리자가 정한 보안 등급 등 데이터셋 메타가
   * 날아간다. 데이터셋 행(이름·등급·출처)은 건드리지 않고, 생성 경로({@link #createDatasetInternal})와 같은 순서로 컬럼 저장 → 테이블 생성만
   * 다시 한다. 새 테이블은 비어 있다 — 러너는 이 TEMP 를 "새로 만든 TEMP" 로 취급한다.
   *
   * <p><b>옛 테이블은 지우지 않고 보관한다(WD-238).</b> 재생성은 이 트랜잭션에서 커밋되고 본 실행(SQL·PYTHON·AI 분류·API 수집)은 다른 연결에서
   * 돌아 한 트랜잭션으로 묶을 수 없다. 예전에는 여기서 옛 테이블을 DROP 해, 본 실행이 실패하면(0 나누기 등) 이전 결과 행이 모두 사라지고 열 메타만 실패한 SQL
   * 의 것으로 바뀐 빈 테이블이 남았다. 이제 옛 테이블을 보관본 이름으로 옮기고({@link DataTableService#moveToRebuildBackup}) 컬럼 메타
   * 행·등급을 돌려준다 — 러너가 스텝 결과에 따라 보관본을 버리거나 되돌린다. 행 검색 색인도 성공 때({@link #discardPipelineTempBackup})
   * 지운다 — 되돌리면 같은 OID·같은 행의 테이블이 돌아와 색인이 그대로 맞는다.
   *
   * @param datasetId 러너 소유 TEMP 데이터셋 id(origin_type=TEMP, source_pipeline_step_id 있음)
   * @param columns 새 사용자 컬럼(러너가 SELECT 결과에서 만든 것)
   * @return 되돌리기 재료
   */
  @Transactional
  public PipelineTempRebuild rebuildPipelineTempTable(
      Long datasetId, List<DatasetColumnRequest> columns) {
    // WD-670: 무엇보다 먼저 데이터셋 행(FOR UPDATE) → 구조 잠금을 잡는다. 아래 보관(이름 바꾸기)이 테넌트 동기화 잠금을 잡은 뒤 컬럼 메타·등급 갱신이
    // 데이터셋 행을 잡으면, 「행 → 동기화」 순서로 잡는 데이터셋 삭제와 거꾸로 기다려 교착(40P01)할 수 있었다.
    writeLock.lockForStructureChange(datasetId);
    DatasetResponse dataset = requirePipelineTemp(datasetId);
    // 검증은 테이블을 옮기기보다 먼저다 — 실패할 컬럼 구성으로 옛 테이블을 건드리지 않는다.
    dataTableService.validateNewColumns(columns);
    Set<String> seenColumnNames = new java.util.HashSet<>();
    for (DatasetColumnRequest col : columns) {
      if (!seenColumnNames.add(col.columnName())) {
        throw duplicateColumnName(col.columnName());
      }
    }
    // 되돌리기 재료는 무엇이든 바꾸기 전에 읽는다.
    List<DatasetColumnSnapshot> columnSnapshot = columnRepository.snapshotByDatasetId(datasetId);
    Long previousLevelId = datasetSecurityService.currentLevelId(datasetId);
    java.time.LocalDateTime previousAutoRaisedAt =
        datasetSecurityService.currentAutoRaisedAt(datasetId);
    // 지문은 바꾸기 전 스냅숏으로 만든다 — 재생성이 커밋되면 컬럼 행 id 가 바뀌어 크래시 뒤 맞춤이 「커밋됨」을 가린다(WD-256).
    long backupTableOid =
        dataTableService.moveToRebuildBackup(
            dataset.tableName(), columnMetaFingerprint(columnSnapshot));
    String backupTableName = DataTableService.rebuildBackupTableName(dataset.tableName());
    columnRepository.deleteByDatasetId(datasetId);
    withColumnNameUniqueAs409(() -> columnRepository.saveBatch(datasetId, columns));
    dataTableService.createTable(dataset.tableName(), columns);
    // 새로 만든 빈 TEMP 에는 이전 실행의 자동 상향 표시를 남기지 않는다(WD-302). 남기면 이번 실행이 등급을 낮추거나 그대로 두어도 보안 탭이
    // 옛 시각으로 「자동 상향되었습니다」를 안내한다. 이번 실행에서 실제로 상향되면 게이트가 다시 찍는다. 실패해 되돌리면 아래 복원이 되살린다.
    datasetSecurityService.clearAutoRaisedMarker(datasetId);
    // 컬럼이 바뀌었으므로 검색 원문·임베딩도 갱신한다(생성 경로와 같은 규칙).
    reindexSearch(datasetId);
    return new PipelineTempRebuild(
        datasetId,
        dataset.tableName(),
        backupTableName,
        backupTableOid,
        columnSnapshot,
        previousLevelId,
        previousAutoRaisedAt);
  }

  /**
   * 재생성한 TEMP 의 스텝이 실패·취소됐을 때 되돌린다(WD-238) — 새 테이블을 지우고 보관본을 원래 이름으로, 컬럼 메타를 재생성 전 행 그대로, 등급을 재생성 전
   * 이상으로 되돌린다. 한 트랜잭션이다(테이블 되돌리기와 메타 되돌리기가 어긋나지 않게). 보관본이 없으면 아무것도 바꾸지 않고 예외를 던진다.
   *
   * @param runAsUserId 등급 복원 감사의 실행 주체
   */
  @Transactional
  public void restorePipelineTempTable(PipelineTempRebuild rebuild, long runAsUserId) {
    // WD-670: 데이터셋 행 → 구조 잠금을 테넌트 동기화 잠금(되돌리기 DDL)보다 먼저 — 재생성과 같은 이유(데이터셋 삭제와의 교착 방지).
    writeLock.lockForStructureChange(rebuild.datasetId());
    requirePipelineTemp(rebuild.datasetId());
    // 저장소 되돌리기를 메타 쓰기보다 먼저 부른다(리뷰 C1). PG 는 DDL 도 이 트랜잭션이라 함께 커밋·롤백된다. Tibero 는 여기서 보관본(OID)만 확인해
    // 없거나 남의 것이면 메타를 쓰기 전에 실패하고, 물리 복원은 아래 메타 복구가 <b>커밋된 뒤</b>로 미룬다 — 그래서 커밋 뒤 어떤 실패·크래시도 「메타=옛 열,
    // 보관본=옛 지문」을 남겨 다음 맞춤이 복원으로 수렴한다(TiberoDataTableStore#restoreRebuildBackup).
    dataTableService.restoreRebuildBackup(
        rebuild.tableName(), rebuild.backupTableName(), rebuild.backupTableOid());
    columnRepository.restoreSnapshot(rebuild.datasetId(), rebuild.columnSnapshot());
    datasetSecurityService.restoreRebuiltPipelineTempLevel(
        rebuild.datasetId(), rebuild.previousLevelId(), runAsUserId);
    datasetSecurityService.restoreAutoRaisedMarker(
        rebuild.datasetId(), rebuild.previousAutoRaisedAt());
    // 컬럼이 되돌아갔으므로 검색 원문·임베딩도 다시 맞춘다.
    reindexSearch(rebuild.datasetId());
  }

  /**
   * 재생성한 TEMP 의 스텝이 성공한 뒤 보관본을 버린다(WD-238). 옛 열 기준 행 검색 색인도 함께 지운다(재생성 전에는 재생성 때 지웠다 — 되돌릴 수 있도록 성공
   * 시점으로 미뤘다). 색인 테이블은 FK 가 없어 따로 지운다.
   *
   * @return 이 실행의 보관본을 지웠는지
   */
  @Transactional
  public boolean discardPipelineTempBackup(PipelineTempRebuild rebuild) {
    // WD-670: 데이터셋 행 → 구조 잠금을 테넌트 동기화 잠금보다 먼저 — 재생성과 같은 이유(데이터셋 삭제와의 교착 방지).
    writeLock.lockForStructureChange(rebuild.datasetId());
    requirePipelineTemp(rebuild.datasetId());
    // 보관본과 행 검색 색인 테이블들을 한 트랜잭션에서 지운다 — 테이블 잠금보다 먼저 동기화 잠금을 잡는다(WD-629, 잠금 순서 규칙).
    dataTableService.lockTenantGrantSyncForDdl();
    boolean existed =
        dataTableService.dropRebuildBackup(
            rebuild.tableName(), rebuild.backupTableName(), rebuild.backupTableOid());
    // 이 실행의 보관본이 아니면(겹친 다른 실행이 이미 지우고 자기 것을 둠) 색인·보관본 모두 그 실행에 맡긴다.
    if (existed) {
      rowSearchIndex.drop(
          new IndexRef(TenantContext.require(), rebuild.datasetId(), rebuild.tableName()));
    }
    return existed;
  }

  /**
   * 크래시로 남은 러너 TEMP 재생성 보관본을 맞춘다(WD-256) — 러너가 기존 TEMP 를 쓰기 전에 부른다. 현재 컬럼 메타 지문으로 저장소에 맡긴다: 보관본 지문과
   * 같으면(재생성 트랜잭션이 롤백돼 메타가 옛 열) 복원, 다르면(재생성이 커밋됨) 보관본 삭제. 복원했으면 컬럼 구성이 메타와 다시 맞으므로 검색 원문을 다시 맞춘다. PG
   * 는 저장소가 아무것도 하지 않는다({@code NONE}).
   *
   * <p>트랜잭션인 이유: 러너는 트랜잭션 밖에서 돌아 RLS 문맥이 없다 — 데이터셋·컬럼 메타 읽기가 이 트랜잭션 안에서 테넌트 문맥을 얻는다.
   */
  @Transactional
  public RebuildBackupState reconcilePipelineTempTable(Long datasetId) {
    // WD-670: 데이터셋 행을 저장소 맞춤(테넌트 동기화 잠금·DDL 을 낼 수 있다)보다 먼저 잡는다 — 데이터셋 삭제(행 → 동기화)와 거꾸로 기다리지 않게.
    // 구조 잠금은 잡지 않는다: 맞춤은 매 실행 쓰기 직전에 불리는데 PG 는 아무것도 하지 않고(NONE), Tibero 는 구조 잠금이 없다 — 잡으면 같은 TEMP 에
    // 쓰는 겹친 실행 때문에 이 실행이 409 로 실패할 뿐이다.
    writeLock.lockRowForStructureChange(datasetId);
    DatasetResponse dataset = requirePipelineTemp(datasetId);
    String fingerprint = columnMetaFingerprint(columnRepository.snapshotByDatasetId(datasetId));
    RebuildBackupState state =
        dataTableService.reconcileRebuildBackup(dataset.tableName(), fingerprint);
    if (state == RebuildBackupState.RESTORED) {
      log.warn(
          "TEMP 데이터셋 {} 의 재생성 보관본을 원래 테이블로 되돌렸습니다(이전 실행이 마무리 전에 멈춘 흔적): {}",
          datasetId,
          dataset.tableName());
      reindexSearch(datasetId);
    } else if (state == RebuildBackupState.DROPPED_LEFTOVER) {
      log.warn(
          "TEMP 데이터셋 {} 의 남은 재생성 보관본을 지웠습니다(재생성은 커밋됐으나 마무리 전에 멈춘 흔적): {}",
          datasetId,
          dataset.tableName());
    }
    return state;
  }

  /**
   * 컬럼 메타 지문(WD-256) — {@code dataset_column} 행의 (id, column_name, data_type) 을 <b>id 순</b>으로 이은
   * 문자열의 SHA-256 앞 32자(소문자 hex). 재생성은 컬럼 행을 지우고 새로 넣어 id 가 바뀌므로, 재생성이 커밋되면 물리 열이 같아도(INTEGER·BIGINT
   * 는 Tibero 에서 둘 다 {@code NUMBER(19)}) 지문이 반드시 달라진다. 되돌리기({@code restoreSnapshot})는 id 까지 그대로 넣어
   * 같은 지문으로 돌아간다.
   *
   * <p>구분: 필드 사이 U+001F(단위 구분자), 행 끝 U+001E(레코드 구분자). 컬럼 이름은 식별자 규칙상 제어 문자를 담을 수 없어 경계가 모호하지 않다. 입력
   * 순서(스냅숏은 column_order 순)와 무관하게 id 로 정렬한다. data_type 이 null 이면 문자열 {@code null} 로 둔다.
   */
  public static String columnMetaFingerprint(List<DatasetColumnSnapshot> columnSnapshot) {
    List<DatasetColumnSnapshot> sorted = new ArrayList<>(columnSnapshot);
    sorted.sort(Comparator.comparingLong(DatasetColumnSnapshot::id));
    StringBuilder text = new StringBuilder();
    for (DatasetColumnSnapshot r : sorted) {
      text.append(r.id())
          .append('\u001F')
          .append(r.columnName())
          .append('\u001F')
          .append(r.dataType())
          .append('\u001E');
    }
    // SearchConfig.sha256 은 UTF-8 SHA-256 소문자 hex — 앞 32자만 지문으로 쓴다.
    return SearchConfig.sha256(text.toString()).substring(0, 32);
  }

  /** 러너 소유 TEMP 만 다시 만들거나 되돌릴 수 있다 — 사용자 데이터셋의 테이블을 옮기거나 지우는 경로가 되지 않게 막는다. */
  private DatasetResponse requirePipelineTemp(Long datasetId) {
    DatasetResponse dataset =
        datasetRepository.findById(datasetId).orElseThrow(() -> new DatasetNotFoundException());
    if (!"TEMP".equals(dataset.originType()) || dataset.sourcePipelineStepId() == null) {
      throw new IllegalArgumentException("파이프라인 TEMP 데이터셋만 다시 만들 수 있습니다: " + datasetId);
    }
    return dataset;
  }

  /** 생성 본체 — 출처 필드 검사는 두 공개 진입점이 맡는다. */
  private DatasetDetailResponse createDatasetInternal(CreateDatasetRequest request, Long userId) {
    // 새 이름 검증은 저장 유형 분기·중복 검사·카탈로그 저장보다 먼저다 — 상한을 넘는 이름은 원래 문자열 비교인 중복 검사를 통과해
    // 버리고, 카탈로그(VARCHAR(100))에 먼저 닿으면 400 이 아니라 제약 오류가 된다. 근거는
    // DataTableService.MAX_TABLE_NAME_LENGTH.
    dataTableService.validateNewTableName(request.tableName());

    // DOCUMENT/FILE 데이터셋은 컬럼 정의가 없어 columns 가 null 로 들어올 수 있다(로봇 등 프로그래매틱
    // API 호출 시). 아래 검증에서 NPE 가 나지 않도록 null 을 빈 목록으로 정규화한다.
    List<DatasetColumnRequest> columns = request.columns() != null ? request.columns() : List.of();
    dataTableService.validateNewColumns(columns);

    // 요청 안의 필드명 중복은 카탈로그 저장 전에 거부한다(WD-99) — 그대로 두면 saveBatch 가 유니크 인덱스에 걸려 어느 필드인지 없는
    // 일반 무결성 오류가 된다. 이름 규칙(소문자만 허용)이 대소문자 변형을 막으므로 문자열 그대로 비교한다.
    Set<String> seenColumnNames = new java.util.HashSet<>();
    for (DatasetColumnRequest col : columns) {
      if (!seenColumnNames.add(col.columnName())) {
        throw duplicateColumnName(col.columnName());
      }
    }

    // Validate PK columns: must be NOT NULL, and GEOMETRY type cannot be a primary key (#199)
    for (DatasetColumnRequest col : columns) {
      if (col.isPrimaryKey() && col.isNullable()) {
        throw primaryKeyNullable(col.columnName());
      }
      // GEOMETRY 컬럼은 GiST 인덱스만 지원하며 B-tree UNIQUE INDEX 생성 불가 → PK 거부
      if (col.isPrimaryKey() && "GEOMETRY".equals(col.dataType())) {
        throw new ColumnModificationException(
            "지오메트리(GEOMETRY) 필드는 기본 키로 지정할 수 없습니다: " + col.columnName());
      }
    }

    // FILE 프리픽스는 서버 생성 전용이다 — 지정하면 다른(숨김·타 테넌트) 데이터셋의 객체 경로를 덮을 수 있다(serverFilePrefix).
    // 빈 값은 "지정 안 함"으로 본다(웹·기존 클라이언트가 빈 입력을 생략하거나 빈 문자열로 보낸다). 저장 전에 거부해 부분 생성이 없게 한다.
    if (request.prefix() != null && !request.prefix().isBlank()) {
      throw new CodedApiException(
          HttpStatus.BAD_REQUEST,
          FILE_PREFIX_NOT_ALLOWED_CODE,
          "파일 데이터셋의 저장 경로(prefix)는 지정할 수 없습니다. 서버가 데이터셋마다 자동으로 만듭니다.");
    }

    requireUnusedNameAndTableName(request.name(), request.tableName());

    if (request.categoryId() != null) {
      categoryRepository
          .findById(request.categoryId())
          .orElseThrow(() -> new CategoryNotFoundException());
    }

    DatasetResponse dataset = datasetRepository.save(request, userId);
    // DOCUMENT/FILE 데이터셋은 data.<table> 동적 테이블이 없으므로(문서는 document_chunk, 파일은 MinIO 에 저장)
    // dataset.table_name 은 메타데이터 식별자로만 쓰이며, 컬럼 영속화/물리 테이블 생성을 건너뛴다.
    if (isTableBacked(request.storageType())) {
      // TABLE 데이터셋만 동적 data.<table> 물리 테이블과 컬럼을 만든다.
      // 위에서 정규화한 columns 를 쓴다 — request.columns() 는 생략 시 null 이라 500(NPE)이 났다(WD-510). 빈 목록은
      // columns: [] 와 같이 생성된다.
      withColumnNameUniqueAs409(() -> columnRepository.saveBatch(dataset.id(), columns));
      dataTableService.createTable(request.tableName(), columns);
    } else if (FILE_TYPE.equals(request.storageType())) {
      // FILE 데이터셋은 MinIO 버킷/프리픽스 매핑만 저장한다(개별 파일 행 없음).
      String bucket =
          request.bucket() != null && !request.bucket().isBlank()
              ? request.bucket()
              : fileObjectStorageService.defaultBucket();
      // 프리픽스는 서버가 데이터셋 id 로 만든다(클라이언트 지정은 위에서 400 으로 거부됨 — serverFilePrefix 참고).
      fileDatasetConfigRepository.save(dataset.id(), bucket, serverFilePrefix(dataset.id()));
    }

    // 데이터셋 생성 감사 로그 (#60/#92)
    userRepository
        .findById(userId)
        .ifPresent(
            u ->
                auditLogService.log(
                    userId,
                    u.username(),
                    "CREATE",
                    "dataset",
                    String.valueOf(dataset.id()),
                    "데이터셋 생성: " + dataset.name(),
                    null,
                    null,
                    "SUCCESS",
                    null,
                    null));

    // 메타·컬럼이 모두 영속화된 뒤 검색 인덱스 갱신
    reindexSearch(dataset.id());

    return getDatasetById(dataset.id());
  }

  /**
   * 데이터셋 메타(이름/설명/컬럼/태그/카테고리)가 영속화된 직후 검색 인덱스를 갱신한다.
   *
   * <ul>
   *   <li>source_text: 같은 쓰기 트랜잭션에서 동기 저장 → 키워드 검색 즉시 노출.
   *   <li>embedding: 커밋 완료 후 비동기 재생성(외부 호출 동반) — 쓰기 트랜잭션/요청 스레드를 막지 않음.
   * </ul>
   *
   * <p>반드시 컬럼·태그까지 INSERT 된 뒤 호출해야 한다(metaReader 가 방금 쓴 데이터를 같은 트랜잭션에서 읽음).
   */
  private void reindexSearch(long datasetId) {
    datasetEmbeddingService.syncSourceText(datasetId); // 동기: 같은 트랜잭션, 키워드 검색 즉시 노출
    events.publishEvent(new DatasetChangedEvent(datasetId)); // 비동기: 커밋 후 임베딩
  }

  /** 물리 테이블이 없는(DOCUMENT/FILE) 데이터셋의 컬럼·행 조작을 거부한다. */
  private void rejectIfDocument(String storageType, String operation) {
    if (DOCUMENT_TYPE.equals(storageType) || FILE_TYPE.equals(storageType)) {
      throw new IllegalArgumentException(storageType + " 데이터셋은 " + operation + " 작업을 지원하지 않습니다");
    }
  }

  /**
   * 데이터셋 목록 한 쪽과 전체 건수를 돌려준다.
   *
   * <p>WD-754: {@code includeTemp=false}(API 기본)면 출처 필터가 없을 때 임시(TEMP) 데이터셋을 목록·건수 모두에서 뺀다. 출처 필터가
   * 있으면 그 필터가 이긴다(규칙은 {@link DatasetRepository#findAll} 참고). 파이프라인 입력 선택처럼 임시 결과가 필요한 호출자는 {@code
   * includeTemp=true} 를 넘긴다.
   *
   * <p>WD-874: {@code sort} 로 정렬 열·방향을 고른다(홈 「최근 데이터셋」은 createdAt desc). 건수는 정렬과 무관하다.
   */
  @Transactional(readOnly = true)
  public PageResponse<DatasetResponse> getDatasets(
      Long categoryId,
      String storageType,
      String originType,
      boolean includeTemp,
      String search,
      int page,
      int size,
      Long currentUserId,
      String status,
      boolean favoriteOnly,
      Long securityLevelId,
      DatasetSort sort) {
    // 목록은 항상 현재 사용자 가시성 조건과 함께 조회한다(스펙 §4.2 1행).
    DatasetVisibility access = datasetAccessGuard.visibility();
    List<DatasetResponse> content =
        datasetRepository.findAll(
            categoryId,
            storageType,
            originType,
            includeTemp,
            search,
            page,
            size,
            currentUserId,
            status,
            favoriteOnly,
            securityLevelId,
            access,
            sort == null ? DatasetSort.DEFAULT : sort); // 정렬 미지정(내부 호출)은 기본(id 오름차순)
    long totalElements =
        datasetRepository.count(
            categoryId,
            storageType,
            originType,
            includeTemp,
            search,
            currentUserId,
            status,
            favoriteOnly,
            securityLevelId,
            access);
    int totalPages = (int) Math.ceil((double) totalElements / size);
    // 조회자별 내보내기 가능 여부(스펙 §4.4) — 리포지토리 행은 조회자를 모르므로 여기서 채운다(자격은 요청 단위 캐시).
    content =
        content.stream()
            .map(
                r ->
                    r.withExportAllowed(
                        datasetAccessGuard.exportAllowedForCurrent(r.securityLevel())))
            .toList();
    return new PageResponse<>(content, page, size, totalElements, totalPages);
  }

  @Transactional(readOnly = true)
  public DatasetDetailResponse getDatasetById(Long id) {
    return getDatasetById(id, null);
  }

  @Transactional(readOnly = true)
  public DatasetDetailResponse getDatasetById(Long id, Long currentUserId) {
    // 수정 시각은 이름·설명보다 먼저 읽는다(WD-2109). 편집 화면·AI 도구가 이 값을 편집 기준(expectedUpdatedAt)으로 되돌려 보내는데,
    // 나중에 읽으면 그 사이 남이 바꾼 새 시각이 옛 이름·설명에 붙어 충돌 확인을 통과하고 남의 변경을 되돌린다.
    // 먼저 읽으면 겹쳤을 때 저장이 거절될 뿐 값은 잃지 않는다.
    var updatedAt = datasetRepository.findUpdatedAtById(id).orElse(null);
    // 수정한 사람도 이어서 읽는다 — 행 수를 센 뒤에 읽으면 그 사이 저장한 사람이 옛 수정 시각과 짝지어 보인다.
    String updatedByUsername =
        datasetRepository
            .findUpdatedByById(id)
            .flatMap(userRepository::findById)
            .map(user -> user.name())
            .orElse(null);

    DatasetResponse dataset =
        datasetRepository
            .findById(id, currentUserId)
            .orElseThrow(() -> new DatasetNotFoundException());

    List<DatasetColumnResponse> columns = columnRepository.findByDatasetId(id);
    // DOCUMENT/FILE 데이터셋은 data.<table> 동적 테이블이 없으므로 countRows(존재하지 않는 테이블 COUNT) 가 실패한다.
    // 문서 행 수는 document_chunk 기준, 파일 개수는 MinIO 오브젝트 목록 기준이며 Task 4 범위 밖이므로 0 으로 반환한다.
    long rowCount =
        (DOCUMENT_TYPE.equals(dataset.storageType()) || FILE_TYPE.equals(dataset.storageType()))
            ? 0L
            : dataTableRowService.countRows(dataset.tableName());

    String createdByUsername =
        datasetRepository
            .findCreatedByById(id)
            .flatMap(userRepository::findById)
            .map(user -> user.name())
            .orElse("unknown");

    List<DatasetDetailResponse.LinkedPipelineInfo> linkedPipelines =
        datasetReferenceRepository.findLinkedPipelines(id);

    return new DatasetDetailResponse(
        dataset.id(),
        dataset.name(),
        dataset.tableName(),
        dataset.description(),
        dataset.category(),
        dataset.storageType(),
        dataset.originType(),
        createdByUsername,
        columns,
        rowCount,
        dataset.createdAt(),
        updatedAt,
        updatedByUsername,
        dataset.isFavorite(),
        dataset.tags(),
        dataset.status(),
        dataset.statusNote(),
        dataset.statusUpdatedBy(),
        dataset.statusUpdatedAt(),
        linkedPipelines,
        dataset.sourcePipelineStepId(),
        dataset.securityLevel(),
        dataset.securityLevelAutoRaisedAt(),
        // 조회자(요청 사용자) 기준 — 요청 밖 호출은 자격 없음(fail-closed)으로 false.
        datasetAccessGuard.exportAllowedForCurrent(dataset.securityLevel()));
  }

  /** 볼 수 있는 데이터셋과 이름이 겹칠 때의 문구 — 조회자가 이미 보는 데이터셋이라 이름을 실어도 된다. */
  static final String DUPLICATE_NAME_MESSAGE = "이미 있는 데이터셋 이름입니다: ";

  /**
   * 테이블명 충돌 문구(WD-155). 테이블명은 data 스키마의 물리 테이블 이름이라 워크스페이스 전체에서 유일해야 하고, 볼 수 없는 데이터셋과 겹쳐도 막을 수밖에
   * 없다. 그래서 보이는 데이터셋과 겹친 경우와 같은 문구로, 받은 값도 싣지 않는다(「알려진 한계」 — deploy.md).
   */
  static final String TABLE_NAME_UNAVAILABLE_MESSAGE = "이 테이블명은 사용할 수 없습니다 — 다른 이름을 입력하세요";

  /**
   * 생성·복제 공통 중복 검사(WD-155). 이름은 조회자가 볼 수 있는 데이터셋 안에서만 겹침을 본다 — 숨긴 데이터셋과 같은 이름이면 그대로 만들어진다(DB 유일 제약
   * 없음, V142). 테이블명은 물리 제약이라 전체에서 보되 문구를 일반화한다.
   *
   * <p>동시 요청 직렬화(WD-540): 이름 잠금 → 테이블명 잠금 순서로 잡는다(고정 순서라 서로 교착하지 않는다). 테이블명은 유일 인덱스가 있지만 검사 뒤 쓰기
   * 사이에 겹치면 늦은 쪽이 인덱스 위반(500)이 되므로, 잠금으로 줄 세워 순차일 때와 같은 409 를 돌려준다.
   */
  private void requireUnusedNameAndTableName(String name, String tableName) {
    requireUnusedName(name, null);
    // 이름 잠금을 잡은 뒤에만 테이블명 잠금을 잡는다 — 모든 경로가 같은 순서라 교착이 없다.
    datasetRepository.acquireTableNameLock(TenantContext.require("데이터셋 테이블명 잠금"), tableName);
    if (datasetRepository.existsByTableName(tableName)) {
      throw new DuplicateDatasetNameException(TABLE_NAME_UNAVAILABLE_MESSAGE);
    }
  }

  /**
   * 이름 중복 검사 공통부(WD-540) — 이름 잠금을 잡은 뒤 볼 수 있는 데이터셋 가운데 같은 이름이 있으면 409 를 던진다.
   *
   * <p>왜 잠금을 먼저 잡나: 이름에는 DB 유일 제약이 없어(V142), 잠금 없이는 같은 이름의 동시 생성·복제·이름 변경이 서로의 미커밋 행을 못 보고 모두 통과한다.
   * 잠금은 호출자 트랜잭션이 끝날 때까지 유지되므로 다음 요청은 커밋된 행을 보고 검사한다(READ COMMITTED). 테넌트는 다른 테넌트 범위 잠금처럼 {@code
   * TenantContext.require} 로 확정한다 — dataset 은 RLS 테이블이라 모든 정상 경로(REST·파이프라인 러너)는 테넌트 컨텍스트 안에서 온다.
   *
   * @param excludeId 이름 변경 시 자기 자신(생성·복제는 null)
   */
  private void requireUnusedName(String name, Long excludeId) {
    datasetRepository.acquireNameLock(TenantContext.require("데이터셋 이름 잠금"), name);
    if (datasetRepository.existsVisibleByName(name, datasetAccessGuard.visibility(), excludeId)) {
      throw new DuplicateDatasetNameException(DUPLICATE_NAME_MESSAGE + name);
    }
  }

  /** 정보 수정 편집 충돌 안내 문구(WD-575) — 웹은 코드로 충돌 창을 띄우고, 코드를 모르는 호출부는 이 문구를 그대로 보인다. */
  static final String EDIT_CONFLICT_MESSAGE = "이 데이터셋은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /**
   * 데이터셋 이름·설명·카테고리 수정.
   *
   * <p>편집 충돌 보호(WD-575): 요청에 편집 기준 버전({@code expectedUpdatedAt})이 있으면 행 잠금을 잡고 읽은 지금 수정 시각과 비교해 다르면
   * 409 EDIT_CONFLICT 로 거부한다. 예전에는 옛 화면에서 설명만 바꿔 저장해도 옛 이름이 다시 써져 다른 사용자의 이름 변경이 조용히 사라졌다. 기준이 없으면
   * 예전처럼 비교 없이 저장한다(세 칸을 모두 보내는 AI 도구 호출 등 기준을 보내지 않는 호출부, 「내 변경으로 덮어쓰기」). AI 도구도 일부 칸만 바꿀 때는 나머지
   * 칸을 지금 값으로 채우며 읽은 기준을 보낸다(WD-2109).
   */
  @Transactional
  public void updateDataset(Long id, UpdateDatasetRequest request, Long userId) {
    datasetRepository.findById(id).orElseThrow(() -> new DatasetNotFoundException());
    // 낙관적 잠금(WD-575) — 존재 확인(404) 뒤, 이름 중복·카테고리 검증보다 먼저 한다: 낡은 화면의 저장에는 낡은 값으로 계산한 검증 오류보다
    // 「다른 곳에서 바뀌었다」를 먼저 알려야 한다. 잠금은 트랜잭션 끝까지 유지되어 동시 저장 둘이 같은 버전으로 통과하지 못한다.
    LocalDateTime currentUpdatedAt =
        datasetRepository
            .lockUpdatedAtById(id)
            .orElseThrow(() -> new DatasetNotFoundException())
            .updatedAt();
    EditConflictException.check(
        request.expectedUpdatedAt(), currentUpdatedAt, EDIT_CONFLICT_MESSAGE);
    // 이름 중복 판정·감사 비교용 저장 전 값은 행 잠금 뒤에 다시 읽는다 — 잠금 전 값은 기준 없이 들어온 동시 저장과 겹치면 남의 변경이 이 저장의
    // 바뀐 항목으로 잡힌다(차트 WD-464 와 같은 이유).
    DatasetResponse current =
        datasetRepository.findById(id).orElseThrow(() -> new DatasetNotFoundException());

    // 이름을 바꿀 때도 볼 수 있는 데이터셋끼리만 겹침을 본다(WD-155) — 예전에는 DB 유일 제약이 걸려, 숨긴 데이터셋 이름으로
    // 바꾸면 409·없는 이름이면 200 으로 갈려 존재가 드러났다.
    if (request.name() != null && !request.name().equals(current.name())) {
      // 새 이름으로 바꿀 때만 생성·복제와 같은 이름 잠금을 잡는다(WD-540) — 같은 새 이름으로의 동시 변경·생성이 함께 통과하지 않게 한다. 이름을
      // 그대로 두는 수정은 잠그지 않아 무관한 같은 이름 생성에 줄 서지 않는다.
      requireUnusedName(request.name(), id);
    }

    if (request.categoryId() != null) {
      categoryRepository
          .findById(request.categoryId())
          .orElseThrow(() -> new CategoryNotFoundException());
    }

    datasetRepository.update(id, request, userId);

    // 이름/설명/카테고리 변경 반영
    reindexSearch(id);

    // 감사(WD-463) — 검증·저장이 모두 끝난 뒤 같은 트랜잭션에서 남긴다.
    auditDatasetUpdate(userId, current);
  }

  /** 데이터셋 정보 수정 감사의 바뀐 항목 키 → 설명용 라벨(WD-463). */
  private static final Map<String, String> DATASET_FIELD_LABELS =
      Map.of("name", "이름", "description", "설명", "category", "카테고리");

  /**
   * 데이터셋 정보 수정 감사(WD-463). 저장 전 값과 저장 후 다시 읽은 값을 비교해 바뀐 항목 <b>이름</b>만 남긴다 — 요청이 아니라 저장값끼리 비교하는 이유:
   * 수정은 전체 교체라 웹이 바뀌지 않은 칸도 함께 보내므로, 요청과 비교하면 그대로인 항목까지 바뀐 것으로 센다. 설명은 null 과 빈 문자열을 같게 본다(화면에서는 둘
   * 다 「설명 없음」). 바뀐 것이 없으면 남기지 않는다. 설명 본문은 싣지 않는다.
   */
  private void auditDatasetUpdate(Long userId, DatasetResponse before) {
    DatasetResponse after =
        datasetRepository.findById(before.id()).orElseThrow(DatasetNotFoundException::new);
    List<String> changed = new ArrayList<>();
    if (!Objects.equals(before.name(), after.name())) changed.add("name");
    if (!Objects.equals(blankToNull(before.description()), blankToNull(after.description()))) {
      changed.add("description");
    }
    if (!Objects.equals(categoryIdOf(before), categoryIdOf(after))) changed.add("category");
    if (changed.isEmpty()) {
      return; // 실제 변경 없음 — 감사 생략
    }
    datasetAuditRecorder.record(
        userId,
        "UPDATE",
        after.id(),
        after.name(),
        "DATASET_UPDATE",
        "데이터셋 수정: "
            + after.name()
            + " (바뀐 항목: "
            + DatasetAuditRecorder.changedLabels(changed, DATASET_FIELD_LABELS)
            + ")",
        Map.of("changedFields", changed));
  }

  private static String blankToNull(String value) {
    return value == null || value.isEmpty() ? null : value;
  }

  private static Long categoryIdOf(DatasetResponse dataset) {
    return dataset.category() == null ? null : dataset.category().id();
  }

  @Transactional
  public void deleteDataset(Long id) {
    // 동시 삭제 직렬화(WD-583): 무엇보다 먼저 데이터셋 행을 FOR UPDATE 로 잠근다. 예전에는 잠금 없이 findById 만 해서 같은 데이터셋 삭제를
    // 동시에 6번 보내면 모두 행을 본 채 진행해 전부 204·감사 DELETE 6건이 남았다. 이제 뒤 요청은 이 잠금에서 앞 요청 커밋을 기다렸다가
    // 행이 없어 404 로 끝나 참조 검사·색인 삭제·DROP·감사가 한 번만 돈다. 행을 가장 먼저 잡아 컬럼·테이블 잠금보다 앞서므로 필드 변경
    // 경로(데이터셋 행 → 테이블)와 잠금 순서가 같다. 데이터 쓰기(DatasetDataWriteLock — 같은 행 KEY SHARE, WD-666)도 이 잠금 뒤로 줄
    // 서므로, DROP 이 커밋된 뒤 들어온 행 추가는 「테이블 없음」 500 이 아니라 404 로 끝난다.
    // WD-675: 행 잠금은 삭제 잠금 증표가 건다 — 일괄 삭제와 같은 길(잠금 규칙은 DatasetDeleteLock 문서).
    DatasetDeleteLock lock = DatasetDeleteLock.acquire(datasetRepository, List.of(id));
    if (lock.lockedIds().isEmpty()) {
      throw new DatasetNotFoundException();
    }
    deleteLocked(lock, TenantSyncLockTiming.BEFORE_EACH_DROP);
  }

  /**
   * 이 트랜잭션에서 삭제 잠금한 데이터셋들을 지운다 — 파이프라인 임시 데이터셋 일괄 삭제({@code
   * TempDatasetService.deleteTempDatasets})용(WD-674). 예전에는 데이터셋마다 {@link #deleteDataset} 을 불러 같은 행
   * 잠금·동기화 잠금을 다시 잡았다. 선행 조건(행 잠금)과 동기화 잠금 시점은 증표 {@link DatasetDeleteLock} 의 규칙을 따른다(WD-675).
   *
   * <p>잠금이 커밋까지 유지돼야 하므로 바깥 트랜잭션 안에서만 부를 수 있다(MANDATORY). 참조 검사·404 방어·감사는 {@link #deleteDataset} 과
   * 같은 본문을 쓴다.
   *
   * @throws IllegalStateException 증표를 만든 트랜잭션이 이미 끝났을 때
   */
  @Transactional(propagation = Propagation.MANDATORY)
  public void deleteLockedDatasets(DatasetDeleteLock lock) {
    deleteLocked(lock, TenantSyncLockTiming.ONCE_BEFORE_FIRST_DELETE);
  }

  /**
   * 삭제 때 테넌트 PYTHON 읽기 권한 동기화 잠금을 언제 잡는지(WD-680 — 예전에는 boolean 이라 호출부에서 뜻이 안 보였다). 규칙은 {@link
   * DatasetDeleteLock} 문서.
   */
  private enum TenantSyncLockTiming {
    /** 단건 삭제 — 테이블 있는 데이터셋의 DROP 직전에 잡는다(참조 거부 409 로 끝나면 잡지 않는다). */
    BEFORE_EACH_DROP,
    /** 일괄 삭제 — 지울 목록에 테이블 있는 데이터셋이 하나라도 있으면 첫 삭제 전에 한 번 잡는다. */
    ONCE_BEFORE_FIRST_DELETE
  }

  /** 단건·일괄 삭제 공용 — 증표의 데이터셋을 읽고 지운다. 동기화 잠금은 {@code syncTiming} 에 따라 잡는다. */
  private void deleteLocked(DatasetDeleteLock lock, TenantSyncLockTiming syncTiming) {
    lock.requireActive();
    List<DatasetResponse> datasets = new ArrayList<>();
    for (Long id : lock.lockedIds()) {
      datasets.add(
          datasetRepository.findById(id).orElseThrow(() -> new DatasetNotFoundException()));
    }
    // 거절될 삭제가 아래에서 남의 승인·공용 잠금을 기다리지 않게, 거부 검사를 모두 먼저 한다.
    for (DatasetResponse dataset : datasets) {
      requireNotPipelineOutput(dataset.id());
    }
    // WD-1819: AI 검수 대기 항목(graph_review_item)은 dataset_id 가 FK 없이 저장돼 여기서 함께 지운다(롤백되면 되돌아온다). 승인·거부
    // 기록은 남긴다. 이 자리인 까닭: 진행 중인 승인은 그래프를 바꾸는 최대 30초 동안 항목 행 잠금을 쥐고 있다 — 구조·테넌트 동기화 잠금을 쥔 채
    // 그 행을 기다리면 같은 테넌트의 다른 삭제까지 멈추므로, 단건·일괄 모두 두 잠금보다 먼저 지운다. 기다린 뒤 승인된 행은 pending 조건이 걸러
    // 남는다.
    for (DatasetResponse dataset : datasets) {
      reviewItemRepository.deletePendingByDataset(dataset.id());
    }
    if (syncTiming == TenantSyncLockTiming.ONCE_BEFORE_FIRST_DELETE
        && datasets.stream().anyMatch(d -> isTableBacked(d.storageType()))) {
      // WD-670: 일괄 삭제는 동기화 잠금을 여기서 한 번 먼저 잡으므로, 테이블마다의 구조 잠금도 그 앞에서(증표의 id 오름차순으로) 모두 잡는다 —
      // 순서 「데이터셋 행 → 구조 → 동기화 → 테이블」. 아래 본문(deleteRowLockedDataset)은 일괄 삭제일 때 구조 잠금을 다시 잡지 않는다.
      for (DatasetResponse dataset : datasets) {
        if (isTableBacked(dataset.storageType())) {
          writeLock.lockStructure(dataset.tableName());
        }
      }
      dataTableService.lockTenantGrantSyncForDdl();
    }
    Map<Long, Instant> graphCleanups = new LinkedHashMap<>();
    for (DatasetResponse dataset : datasets) {
      deleteRowLockedDataset(dataset, syncTiming, graphCleanups);
    }
    // WD-2041: 지운 표와 노드를 함께 쓰던, 먼저 지운 데이터셋의 그래프 정리를 바로 다시 하게 한다. 남의 출처 행을 잠그므로 마지막에 한 번만 한다.
    tableGraphSync.retrySharedCleanups(graphCleanups);
  }

  /**
   * 파이프라인 스텝 출력 데이터셋으로 참조 중이면 삭제를 거부한다(#126) — FK 위반 500 대신 409 로 알린다. 데이터셋 행이 이미 삭제 잠금돼 있어 검사 뒤에 새
   * 출력 연결이 끼어들지 못한다.
   */
  private void requireNotPipelineOutput(Long id) {
    int referencingStepCount = datasetReferenceRepository.countStepsByOutputDataset(id);
    if (referencingStepCount > 0) {
      throw new DatasetInUseException(
          referencingStepCount + "개 파이프라인 스텝이 이 데이터셋을 출력으로 참조하고 있어 삭제할 수 없습니다.");
    }
  }

  /**
   * 데이터셋 행이 이미 삭제 잠금된 상태에서의 데이터셋 하나 삭제 본문. 출력 참조 거부 검사와 검수 대기 항목 삭제는 {@link #deleteLocked} 가 먼저 했다.
   *
   * @param syncTiming {@link TenantSyncLockTiming#BEFORE_EACH_DROP} 이면 테이블 DROP 직전에 동기화 잠금을 잡는다 —
   *     일괄 삭제는 이미 잡았다
   * @param graphCleanups 그래프 정리를 잡았으면 이 데이터셋의 정리 시각을 더한다(WD-2041)
   */
  private void deleteRowLockedDataset(
      DatasetResponse dataset, TenantSyncLockTiming syncTiming, Map<Long, Instant> graphCleanups) {
    Long id = dataset.id();

    // DOCUMENT/FILE 데이터셋은 생성 시 동적 테이블을 만든 적이 없으므로 DROP 을 시도하지 않는다.
    // (오늘은 DROP TABLE IF EXISTS 라 FILE 을 걸러도 무해하지만, 생성/삭제 로직의 대칭성을 위해
    // isTableBacked 로 통일한다.) document_file/document_chunk 행, file_dataset_config 행은
    // dataset 삭제 시 FK CASCADE 로 함께 제거된다.
    if (isTableBacked(dataset.storageType())) {
      // WD-670: 행 잠금 뒤·테넌트 동기화 잠금 앞에서 구조 잠금을 잡는다 — 출력 없는 DML 스텝처럼 데이터셋 행을 잡지 않고 이 테이블에 쓰는
      // 파이프라인이 끝난 뒤에 지운다(시간 넘으면 409). 순서: 데이터셋 행 → 구조 → 동기화 → 테이블. 단건 삭제만 여기서 잡는다(참조 거부 409 면
      // 잡지 않음) — 일괄 삭제는 deleteLocked 가 동기화 잠금 앞에서 이미 잡았다(다시 잡지 않음).
      if (syncTiming == TenantSyncLockTiming.BEFORE_EACH_DROP) {
        writeLock.lockStructure(dataset.tableName());
      }
      // 색인·원본·(TEMP 면) 재생성 보관본까지 기존 테이블 여럿을 이 트랜잭션에서 지운다 — 어떤 테이블 잠금보다 먼저 테넌트 PYTHON 읽기 권한
      // 동기화 잠금을 잡는다(WD-629, 잠금 순서 규칙). 순서는 「데이터셋 행 → 동기화 → 테이블」 하나다
      // (WD-666 — 출력 맞바꿈·임시 데이터셋 일괄 삭제도 같은 순서. WD-655 는 이 순서를 바꾸지 않는다).
      // 일괄 삭제는 삭제 시작 전에 이미 잡았다(WD-675, DatasetDeleteLock 문서).
      if (syncTiming == TenantSyncLockTiming.BEFORE_EACH_DROP) {
        dataTableService.lockTenantGrantSyncForDdl();
      }
      // 색인 테이블은 FK 가 없어 CASCADE 로 사라지지 않는다 — 원본과 함께 지운다.
      rowSearchIndex.drop(new IndexRef(TenantContext.require(), id, dataset.tableName()));
      dataTableService.dropTable(dataset.tableName());
      // 러너 TEMP 는 재생성 도중 서버가 멈춰 남은 보관본이 있을 수 있다(WD-238) — 데이터셋과 함께 지워 고아로 남기지 않는다.
      if ("TEMP".equals(dataset.originType())) {
        dataTableService.dropRebuildBackup(
            dataset.tableName(),
            DataTableService.rebuildBackupTableName(dataset.tableName()),
            null);
      }
    }
    columnRepository.deleteByDatasetId(id);
    // 벡터·키워드 색인 명시 삭제(ADR 0002 결정 6). pgvector 는 FK CASCADE 라 할 일이 없지만, 별도 벡터 저장소는 CASCADE 가 없어 이
    // 호출이 정리 경로다. 카탈로그와 이 데이터셋 문서들의 청크 색인을 함께 지운다.
    long tenantId = TenantContext.require();
    datasetVectorIndex.deleteAll(tenantId, List.of(id));
    chunkVectorIndex.deleteAllOfDatasets(tenantId, List.of(id));
    // WD-2041: 표 데이터셋이 그래프에 만든 노드·관계를 지우도록 맡긴다 — 실제 정리는 커밋 뒤 워커가 한다(롤백되면 예정도 없다). 행 삭제 바로
    // 앞인 까닭: 반영 작업 행(CASCADE 로 사라진다)이 아직 있어야 도는 중인지 알 수 있고, 그 행 잠금은 CASCADE 가 잡던 것과 같은 자리라 잠금
    // 순서(데이터셋 행 → 작업 행)가 바뀌지 않는다. 문서·파일 데이터셋의 출처는 정리하지 않는다.
    if (isTableBacked(dataset.storageType())) {
      tableGraphSync.requestCleanupOnDelete(id).ifPresent(dueAt -> graphCleanups.put(id, dueAt));
    }
    // WD-2043: 이 테이블을 읽던 파이프라인 SQL 을 뒤에도 등급으로 판정할 수 있게, 행을 지우기 전에 이름·등급을 남긴다. TEMP 는 러너의
    // 작업 테이블이라, DOCUMENT/FILE 은 SQL 로 읽는 테이블이 없어 남기지 않는다.
    if (isTableBacked(dataset.storageType())) {
      if ("TEMP".equals(dataset.originType())) {
        // WD-2065: 삭제 기록이 없는 대신, 실행 뒤에 올린 등급을 스텝 실행 기록에 남긴다 — 지운 뒤 옛 오류가 다시 보이지 않게.
        datasetSecurityService.keepLevelInStepRecords(id);
      } else {
        datasetAccessRepository.recordDeletedTable(id);
      }
    }
    // 방어(WD-583): 위 잠금으로 이미 직렬화되지만, 지운 행이 없으면 성공(204)·감사로 끝내지 않고 404 로 롤백한다.
    if (datasetRepository.deleteById(id) == 0) {
      throw new DatasetNotFoundException();
    }
    // 데이터 변경 트리거는 FK 가 아니라 config.datasetIds(JSONB)로 감시하므로 삭제가 전파되지 않는다(WD-221). 남겨 두면 폴러가 매
    // 주기 「행 수 0 ≠ 직전값」으로 보고 삭제된 데이터셋으로 파이프라인을 계속 실행했다 — 같은 트랜잭션에서 감시 목록·스냅숏에서 뺀다.
    triggerRepository.removeWatchedDataset(id);
    // WD-1329: 온톨로지 연결·매핑 행은 dataset_id 를 FK 없이 저장해(감사 테이블 패턴) 데이터셋 삭제로 사라지지 않는다. 온톨로지
    // 사용 개수(datasetCount)와 삭제 가능 여부 판정이 이 두 표를 세므로, 남겨 두면 데이터셋이 없는데도 개수가 안 줄고 온톨로지를 영영
    // 지울 수 없다 — triggerRepository 와 같이 같은 트랜잭션에서 정리한다(롤백되면 함께 되돌아간다). 단건·일괄(임시 데이터셋) 삭제가
    // 모두 이 본문을 지나므로 한 곳이면 된다.
    datasetOntologyRepository.deleteByDataset(id);
    mappingRepository.deleteByDataset(id);

    // 데이터셋 삭제 감사 로그 (#60/#92)
    var auth =
        org.springframework.security.core.context.SecurityContextHolder.getContext()
            .getAuthentication();
    if (auth != null && auth.getPrincipal() instanceof Long userId) {
      userRepository
          .findById(userId)
          .ifPresent(
              u ->
                  auditLogService.log(
                      userId,
                      u.username(),
                      "DELETE",
                      "dataset",
                      String.valueOf(id),
                      "데이터셋 삭제: " + dataset.name(),
                      null,
                      null,
                      "SUCCESS",
                      null,
                      null));
    }
  }

  /** 행위자 없는 내부·테스트 경로 — 감사는 행위자 "system" 으로 남는다. 사용자 요청은 userId 를 받는 오버로드로 들어온다. */
  @Transactional
  public DatasetColumnResponse addColumn(Long datasetId, AddColumnRequest request) {
    return addColumn(datasetId, request, null);
  }

  /** 필드를 추가하고, 성공하면 감사(WD-463, FIELD_ADD)를 남긴다. */
  @Transactional
  public DatasetColumnResponse addColumn(Long datasetId, AddColumnRequest request, Long userId) {
    DatasetResponse dataset =
        datasetRepository.findById(datasetId).orElseThrow(() -> new DatasetNotFoundException());
    rejectIfDocument(dataset.storageType(), "컬럼 관리");

    // WD-531: 필드 목록·데이터 테이블을 읽기 전에 데이터셋 행 잠금으로 같은 데이터셋의 필드 변경을 직렬화한다. 잠금 없이 두면 두 요청이
    // 각자 데이터 테이블을 읽어(행 수 세기 — 공유 잠금) 쥔 채 서로의 ALTER TABLE(배타 잠금)을 기다려 교착이 나고, 중복 이름 확인도
    // 읽기와 쓰기 사이 틈으로 둘 다 통과한다. 필드 삭제·이름 바꾸기와 같은 잠금(매핑 저장과도 직렬화)이라 잠금 순서도 같다.
    mappingReferenceService.lockForColumnChange(datasetId);
    // WD-670: 행 잠금 바로 뒤 구조 잠금 — 데이터 저장소에 직접 쓰는 파이프라인 SQL 스텝·실행기 적재가 끝난 뒤에 DDL 을 낸다(시간 넘으면 409).
    writeLock.lockStructure(dataset.tableName());

    DatasetColumnRequest colRequest =
        new DatasetColumnRequest(
            request.columnName(),
            request.displayName(),
            request.dataType(),
            request.maxLength(),
            request.isNullable(),
            request.isIndexed(),
            request.description(),
            request.isPrimaryKey());
    // 카탈로그 저장 전에 새 컬럼(예약어·이름 길이·타입)을 검증한다 — 생성 경로와 같은 이유.
    dataTableService.validateNewColumns(List.of(colRequest));

    // 같은 이름 필드가 이미 있으면 카탈로그 저장·DDL 전에 거부한다(WD-99) — 그대로 두면 columnRepository.save 가 유니크 인덱스에
    // 걸려 「어느 필드인지」 없는 일반 무결성 오류가 된다. 목록은 한 번만 읽어 아래 PK 인덱스 재구성에도 쓴다.
    List<DatasetColumnResponse> existingColumns = columnRepository.findByDatasetId(datasetId);
    boolean nameTaken =
        existingColumns.stream().anyMatch(c -> c.columnName().equals(request.columnName()));
    if (nameTaken) {
      throw duplicateColumnName(request.columnName());
    }
    // WD-603: 필드 수 상한 — 잠금 뒤 읽은 목록 기준이라 동시 추가도 한도를 넘지 못한다. 카탈로그 저장·DDL 전에 막아 500 대신 400.
    dataTableService.validateColumnCountForAdd(existingColumns.size());

    long rowCount = dataTableRowService.countRows(dataset.tableName());
    if (rowCount > 0 && !request.isNullable()) {
      throw new ColumnModificationException(
          "데이터가 있는 데이터셋에는 NULL 허용을 끈 필드를 추가할 수 없습니다. NULL 허용으로 추가한 뒤 값을 채우고 바꾸세요.");
    }

    // PK validation
    if (request.isPrimaryKey() && rowCount > 0) {
      throw new ColumnModificationException(
          "데이터가 있는 데이터셋에는 기본 키 필드를 추가할 수 없습니다. 필드를 먼저 추가해 값을 채운 뒤 기본 키로 지정하세요.");
    }
    if (request.isPrimaryKey() && request.isNullable()) {
      throw primaryKeyNullable(request.columnName());
    }

    int nextOrder = columnRepository.getMaxOrder(datasetId) + 1;

    DatasetColumnResponse column =
        withColumnNameUniqueAs409(() -> columnRepository.save(datasetId, colRequest, nextOrder));
    dataTableService.addColumn(dataset.tableName(), colRequest);

    if (request.isPrimaryKey()) {
      // 기존 PK 필드(컬럼 순서대로) 뒤에 방금 추가한 필드를 붙인다 — 새 필드는 최대 순서 + 1 이라 다시 읽은 결과와 순서가 같다.
      List<String> pkColumnNames = new ArrayList<>();
      for (DatasetColumnResponse c : existingColumns) {
        if (c.isPrimaryKey()) {
          pkColumnNames.add(c.columnName());
        }
      }
      pkColumnNames.add(column.columnName());
      dataTableService.recreatePrimaryKeyIndex(dataset.tableName(), pkColumnNames);
    }

    // 컬럼 추가 반영
    reindexSearch(datasetId);

    // 감사(WD-463) — 검증·DDL 이 모두 끝난 뒤. 필드 이름만 싣는다(표시 이름·설명 본문은 싣지 않음).
    datasetAuditRecorder.record(
        userId,
        "UPDATE",
        datasetId,
        dataset.name(),
        "FIELD_ADD",
        "필드 추가: " + dataset.name() + "." + column.columnName(),
        Map.of("columnId", column.id(), "columnName", column.columnName()));

    return column;
  }

  /** 행위자 없는 내부·테스트 경로 — 감사는 행위자 "system" 으로 남는다. 사용자 요청은 userId 를 받는 오버로드로 들어온다. */
  @Transactional
  public void updateColumn(Long datasetId, Long columnId, UpdateColumnRequest request) {
    updateColumn(datasetId, columnId, request, null);
  }

  /** 필드를 수정하고, 실제로 바뀐 항목이 있으면 감사(WD-463, FIELD_UPDATE)를 남긴다. */
  @Transactional
  public void updateColumn(
      Long datasetId, Long columnId, UpdateColumnRequest request, Long userId) {
    DatasetResponse dataset =
        datasetRepository.findById(datasetId).orElseThrow(() -> new DatasetNotFoundException());
    rejectIfDocument(dataset.storageType(), "컬럼 관리");

    // WD-186: 이름·타입을 바꿀 수 있는 요청이면 필드를 읽기 전에 매핑 저장과 직렬화하는 잠금을 잡는다 — 아래에서 읽는 현재 필드
    // 이름이 잠금 뒤의 값이어야 매핑 연쇄 갱신·타입 판정이 어긋나지 않는다. 설명만 고치는 요청(설명 칸 인라인 편집)은 매핑과 무관해
    // 잠그지 않는다.
    if (request.columnName() != null || request.dataType() != null) {
      mappingReferenceService.lockForColumnChange(datasetId);
      // WD-670: 이름·타입 변경 DDL 전 구조 잠금(행 잠금 바로 뒤).
      writeLock.lockStructure(dataset.tableName());
    } else if (request.maxLength() != null
        || request.isNullable() != null
        || request.isIndexed() != null
        || request.isPrimaryKey() != null) {
      // WD-531: 이름·타입 외 변경(길이·NULL 허용·인덱스·기본 키)도 데이터 테이블 DDL 을 낼 수 있어, 같은 데이터셋의 다른 필드 변경
      // (추가·삭제·기본 키)과 직렬화하도록 데이터셋 행은 잡는다. 매핑과 무관해 매핑·온톨로지 잠금은 잡지 않는다. 표시명·설명만 고치는
      // 요청은 DDL 이 없어 지금처럼 잠그지 않는다.
      datasetRepository.lockForColumnChange(datasetId);
      // WD-670: 길이·NULL 허용·인덱스·기본 키 DDL 전 구조 잠금(행 잠금 바로 뒤).
      writeLock.lockStructure(dataset.tableName());
    }

    // WD-1953: 편집 기준이 있으면 필드 행을 잠근 뒤 읽는다 — 설명·표시명만 고치는 저장은 데이터셋 행을 잠그지 않으므로 필드 행에서 줄
    // 세운다. 잠금 전에는 이 필드를 읽지 않는다(MyBatis 로컬 캐시). 없는 필드는 아래 조회가 알린다.
    if (request.expected() != null) {
      columnRepository.lockById(columnId);
    }

    DatasetColumnResponse column =
        columnRepository
            .findById(columnId)
            .orElseThrow(() -> new IllegalArgumentException("필드를 찾을 수 없습니다: " + columnId));

    Long columnDatasetId =
        columnRepository
            .findDatasetIdByColumnId(columnId)
            .orElseThrow(() -> new IllegalArgumentException("필드를 찾을 수 없습니다: " + columnId));

    if (!columnDatasetId.equals(datasetId)) {
      throw new IllegalArgumentException("이 데이터셋의 필드가 아닙니다: " + columnId);
    }

    // WD-1953: 타입·중복 이름·데이터 유무 검증보다 앞 — 옛 화면의 저장은 검증 오류가 아니라 충돌로 알린다.
    requireExpectedColumn(request, column);

    // WD-636: 생성·추가와 같은 정준 타입 집합·예외·문구(400) — 입력값의 제어·서식 문자는 지우고, 빈 타입("")은 「데이터 타입을
    // 입력하세요」로 안내한다(이 요청은 모든 항목이 선택이라 @NotBlank 를 걸 수 없다). 정준 타입은 요청 record 가 이미 대문자로 맞췄다.
    if (request.dataType() != null) {
      ColumnPhysicalType.requireKnownDataType(request.dataType());
    }

    // WD-186: 매핑 속성에 연결된 필드의 타입을 그 속성 자료형과 맞지 않게 바꾸면 DDL 전에 409 로 막는다(지식 모델 쪽 WD-185 와
    // 대칭). 매핑은 아직 옛 이름을 들고 있으므로 현재(변경 전) 이름으로 판정한다 — 이름 연쇄 갱신은 아래 이름 변경 DDL 뒤에 일어난다.
    if (request.dataType() != null && !request.dataType().equals(column.dataType())) {
      mappingReferenceService.assertColumnTypeCompatible(
          datasetId, column.columnName(), request.dataType());
    }

    long rowCount = dataTableRowService.countRows(dataset.tableName());

    // 1단계: 던질 수 있는 검증을 모두 끝낸 뒤에 물리 DDL 을 실행한다. PG 는 DDL 도 트랜잭션이라 검증 실패 시 함께 롤백되지만, 외부
    // 저장소(Tibero)의 DDL 은 자동 커밋이라 DDL 뒤에 검증이 실패하면 메타데이터는 그대로인데 물리 컬럼만 바뀐 채 남는다(WD-74).
    // 검증들의 상대 순서는 예전 그대로 두어, 여러 조건이 동시에 걸릴 때 어떤 예외가 나는지도 바뀌지 않게 한다. 예외: 타입·길이 입력값 검사는
    // 「데이터가 있으면 타입·길이를 바꿀 수 없음」보다 앞이다(WD-673, 아래 설명).
    boolean renaming =
        request.columnName() != null && !request.columnName().equals(column.columnName());
    if (renaming) {
      // 다른 필드와 같은 이름으로 바꾸려 하면 DDL(renameIndex·renameColumn) 전에 거부한다(WD-99). 자기 자신은 비교에서
      // 뺀다(excludeColumnId). 목록 전체 대신 EXISTS 한 번으로 묻는다.
      if (columnRepository.existsByDatasetIdAndColumnName(
          datasetId, request.columnName(), columnId)) {
        throw duplicateColumnName(request.columnName());
      }
      if (rowCount > 0) {
        throw new ColumnModificationException("데이터가 있는 데이터셋에서는 필드명을 바꿀 수 없습니다.");
      }
      // 새 이름 검증(예약어·형식·길이 상한)을 DDL 전에 미리 한다. renameIndex·renameColumn 도 같은 검증을 하지만, 그건 DDL 직전이라
      // 그 앞의 다른 검증이 실패하는 경우를 막지 못한다.
      dataTableService.validateNewColumnName(request.columnName());
    }

    boolean typeChanging =
        request.dataType() != null && !request.dataType().equals(column.dataType());
    // 실효 타입 = 요청 타입, 없으면 현재 타입(WD-636). 길이 변경 판정과 저장소 길이 검사가 같은 값을 본다.
    String effectiveType = request.dataType() != null ? request.dataType() : column.dataType();
    // WD-655: 타입 없이 길이만 보낸 VARCHAR 수정({maxLength})도 길이 변경이다(물리 컬럼도 ALTER 해야 메타데이터와 어긋나지 않는다).
    // 비교는 실제 길이로 한다 — 길이 없이 저장된 VARCHAR 는 현재 저장소의 기본 길이다(PG 255, Tibero 4000).
    boolean sizeChanging =
        !typeChanging
            && "VARCHAR".equals(effectiveType)
            && request.maxLength() != null
            && request.maxLength()
                != dataTableService.currentBackend().effectiveVarcharLength(column.maxLength());
    // 검색 대상 필드를 TEXT/VARCHAR 밖 타입으로 바꾸면 색인 텍스트를 만들 수 없다 — 먼저 해제하게 한다(409).
    if (typeChanging
        && !SearchIndexSettingsService.SEARCHABLE_TYPES.contains(request.dataType())
        && searchColumnRepository.isSearchable(columnId)) {
      throw new IllegalStateException("검색 대상 필드는 TEXT/VARCHAR 이외 타입으로 바꿀 수 없습니다. 검색 탭에서 먼저 해제하세요.");
    }
    // WD-636: 새 타입·길이를 현재 저장소 규칙(Tibero VARCHAR 상한 4000 등)으로 DDL 전에 검사한다. 타입 변경 DDL 도 같은 검사를 하지만
    // 그건 이름 변경 DDL 뒤라, Tibero(자동 커밋 DDL)에서는 이름만 바뀐 채 실패할 수 있었다. 타입 없이 길이만 보낸 요청도 기존 타입이
    // VARCHAR 면 검사한다(실효 타입 = 요청 타입, 없으면 현재 타입) — 예전에는 타입이 없으면 길이 상한을 건너뛰었다.
    // WD-673: 이 입력값 검사(범위 밖 길이 등)는 아래 「데이터가 있으면 바꿀 수 없음」 규칙보다 먼저 한다 — 데이터가 있는 데이터셋에 길이
    // 0·99999 를 보내면 입력 자체가 틀렸다는 범위 문구가 나와야 하는데, 예전에는 「필드 길이를 바꿀 수 없습니다」가 먼저 나가 빈 데이터셋에서만
    // 진짜 이유를 알 수 있었다. 검색 대상 409 뒤에 두는 건 Tibero 의 GEOMETRY 미지원 400 이 그 409 를 가리지 않게 하려는 것이다.
    boolean varcharLengthGiven = request.maxLength() != null && "VARCHAR".equals(effectiveType);
    if (typeChanging || varcharLengthGiven) {
      // 정준 타입은 위(매핑 판정 앞)에서 확인했으므로 저장소 한도만 본다(WD-655).
      dataTableService.validateKnownColumnTypeLimits(effectiveType, request.maxLength());
    }
    if (typeChanging && rowCount > 0) {
      throw new ColumnModificationException("데이터가 있는 데이터셋에서는 필드의 데이터 타입을 바꿀 수 없습니다.");
    }
    if (sizeChanging && rowCount > 0) {
      throw new ColumnModificationException("데이터가 있는 데이터셋에서는 필드 길이를 바꿀 수 없습니다.");
    }

    // Prevent making PK column nullable
    if (request.isNullable() != null
        && request.isNullable()
        && (request.isPrimaryKey() != null ? request.isPrimaryKey() : column.isPrimaryKey())) {
      throw primaryKeyNullable(column.columnName());
    }

    // Handle primary key changes (검증만 — 인덱스 재생성은 메타 저장 뒤)
    if (request.isPrimaryKey() != null && request.isPrimaryKey() != column.isPrimaryKey()) {
      if (request.isPrimaryKey()) {
        // Setting as PK: validate NOT NULL
        boolean nullable =
            request.isNullable() != null ? request.isNullable() : column.isNullable();
        if (nullable) {
          throw primaryKeyNullable(column.columnName());
        }
        // NULL 검사가 중복 검사보다 먼저여야 한다. 중복 검사(COUNT DISTINCT)는 NULL 을 세지 않아, NULL 만 있는 컬럼이
        // "중복값" 메시지로 둔갑한다. 예전에는 setColumnNullable 이 먼저 실행돼 NOT NULL 메시지가 났으므로 그 동작을 유지한다.
        // 데이터가 있으면 이름 변경은 거부되므로 현재 물리 이름은 column.columnName() 이다.
        if (rowCount > 0
            && request.isNullable() != null
            && !request.isNullable()
            && column.isNullable()
            && dataTableRowService.hasNulls(dataset.tableName(), column.columnName())) {
          throw new ColumnModificationException(
              "NOT NULL 로 변경할 수 없습니다: 컬럼 '" + column.columnName() + "' 에 NULL 값이 존재합니다.");
        }
        // Check data uniqueness if dataset has data.
        // 데이터가 있으면 이름 변경은 위에서 이미 거부됐으므로, 이 검사는 DDL 전이어도 지금 물리 이름 그대로 읽는다.
        if (rowCount > 0) {
          List<DatasetColumnResponse> allColumns = columnRepository.findByDatasetId(datasetId);
          String colName =
              request.columnName() != null ? request.columnName() : column.columnName();
          List<String> pkColNames = new java.util.ArrayList<>();
          for (DatasetColumnResponse c : allColumns) {
            if (c.isPrimaryKey() || c.id().equals(columnId)) {
              String name = c.id().equals(columnId) ? colName : c.columnName();
              if (!pkColNames.contains(name)) {
                pkColNames.add(name);
              }
            }
          }
          if (!pkColNames.contains(colName)) pkColNames.add(colName);

          if (!dataTableRowService.checkDataUniqueness(dataset.tableName(), pkColNames)) {
            throw new ColumnModificationException("기본 키를 설정할 수 없습니다. 데이터에 중복값이 존재합니다.");
          }
        }
      }
    }

    // 2단계: 물리 DDL — 이름 → 타입·크기 → NULL 허용 → 인덱스 순(예전과 같은 순서).
    if (renaming) {
      // GEOMETRY 필드는 인덱스를 켜지 않아도 GiST 가 자동으로 붙으므로 함께 이름을 맞춘다(WD-100). 그 밖의 필드는 인덱스가 있을 때만.
      if (column.isIndexed() || "GEOMETRY".equalsIgnoreCase(column.dataType())) {
        dataTableService.renameIndex(
            dataset.tableName(), column.columnName(), request.columnName());
      }
      dataTableService.renameColumn(dataset.tableName(), column.columnName(), request.columnName());
      // WD-186: 이 데이터셋의 매핑(draft·active)이 옛 필드 이름을 가리키면 같은 트랜잭션에서 새 이름으로 바꾼다(상태는 그대로).
      mappingReferenceService.renameColumn(datasetId, column.columnName(), request.columnName());
    }

    if (typeChanging || sizeChanging) {
      String currentColName =
          request.columnName() != null ? request.columnName() : column.columnName();
      // 길이만 보낸 수정은 요청 타입이 null 이므로 실효 타입(VARCHAR)·새 길이로 바꾼다(WD-655).
      dataTableService.alterColumnType(
          dataset.tableName(),
          currentColName,
          effectiveType,
          request.maxLength(),
          column.dataType());
    }

    if (request.isNullable() != null && request.isNullable() != column.isNullable()) {
      String currentColName =
          request.columnName() != null ? request.columnName() : column.columnName();
      try {
        // 데이터 존재 여부와 무관하게 시도하고, DB 가 거부하면 친화적인 메시지로 변환한다.
        // - NOT NULL → NULL 허용: 항상 안전
        // - NULL 허용 → NOT NULL: 컬럼에 NULL 값이 있으면 DB 가 거부(PG SQLSTATE 23502)
        // 거부는 Spring DataIntegrityViolationException 으로 온다(WD-485): PG 저장소는 플랫폼 DSLContext 의
        // ExceptionTranslatorExecuteListener 가 jOOQ 예외를 Spring 계층으로 번역하고, Tibero 저장소는 jOOQ 를 쓰지
        // 않는다.
        // 그래서 예전에 함께 잡던 jOOQ IntegrityConstraintViolationException 은 이 경로에 올 수 없어 뺐다.
        dataTableService.setColumnNullable(
            dataset.tableName(), currentColName, request.isNullable());
      } catch (DataIntegrityViolationException e) {
        if (!request.isNullable()) {
          throw new ColumnModificationException(
              "NOT NULL 로 변경할 수 없습니다: 컬럼 '" + currentColName + "' 에 NULL 값이 존재합니다.");
        }
        throw e;
      }
    }

    if (request.isIndexed() != null && request.isIndexed() != column.isIndexed()) {
      String currentColName =
          request.columnName() != null ? request.columnName() : column.columnName();
      dataTableService.setColumnIndex(
          dataset.tableName(), currentColName, request.isIndexed(), effectiveType);
    }

    // 이름 변경이 사전 검사를 지나 카탈로그 유니크 제약에 걸리는 경우도 같은 409 로(WD-99).
    withColumnNameUniqueAs409(() -> columnRepository.update(columnId, request));

    // Recreate PK index if PK flag changed
    if (request.isPrimaryKey() != null && request.isPrimaryKey() != column.isPrimaryKey()) {
      List<DatasetColumnResponse> updatedColumns = columnRepository.findByDatasetId(datasetId);
      List<String> pkColumnNames =
          updatedColumns.stream()
              .filter(DatasetColumnResponse::isPrimaryKey)
              .map(DatasetColumnResponse::columnName)
              .toList();
      if (rowCount > 0 && request.isPrimaryKey()) {
        // Use regular (non-concurrent) index creation here because updateColumn() is
        // @Transactional.
        // CREATE INDEX CONCURRENTLY cannot run inside a transaction block.
        // The regular CREATE UNIQUE INDEX will briefly lock the table but is safe within the
        // transaction.
        dataTableService.recreatePrimaryKeyIndex(dataset.tableName(), pkColumnNames);
      } else {
        dataTableService.recreatePrimaryKeyIndex(dataset.tableName(), pkColumnNames);
      }
    }

    // 컬럼명/표시명/타입 등 변경 반영 (PK 플래그만 바뀌어도 무해)
    reindexSearch(datasetId);

    // 감사(WD-463) — 저장 전(column)과 저장 후 다시 읽은 값을 비교해 바뀐 항목 이름만 남긴다.
    auditColumnUpdate(userId, dataset, column);
    // WD-1833: 타입·크기 변경은 저장된 값의 모양을 바꾸므로 그래프 반영을 등록한다(이름·설명만의 수정은 아니다).
    if (typeChanging || sizeChanging) {
      tableGraphSync.request(datasetId);
    }
  }

  /** 필드 편집 충돌 문구(WD-1953). */
  private static final String COLUMN_CONFLICT_MESSAGE =
      "이 필드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /**
   * 저장이 바꾸려는 칸을 화면이 본 뒤 남도 바꿨으면 409(WD-1953). 요청에 싣지 않은(null) 칸은 바꾸지 않으므로 건너뛴다. 기준이 없으면 비교하지 않는다.
   */
  private static void requireExpectedColumn(
      UpdateColumnRequest request, DatasetColumnResponse current) {
    UpdateColumnRequest.Expected expected = request.expected();
    if (expected == null) {
      return;
    }
    if (overwritesOthersChange(request.columnName(), expected.columnName(), current.columnName())
        || overwritesOthersChange(
            request.displayName(), expected.displayName(), current.displayName())
        || overwritesOthersChange(request.dataType(), expected.dataType(), current.dataType())
        || overwritesOthersChange(request.maxLength(), expected.maxLength(), current.maxLength())
        || dropsOthersMaxLength(request, expected, current)
        || overwritesOthersChange(request.isNullable(), expected.isNullable(), current.isNullable())
        || overwritesOthersChange(request.isIndexed(), expected.isIndexed(), current.isIndexed())
        || overwritesOthersChange(
            request.description(), expected.description(), current.description())) {
      throw new EditConflictException(COLUMN_CONFLICT_MESSAGE);
    }
  }

  /**
   * 타입을 VARCHAR 에서 다른 것으로 바꾸면 저장된 길이가 지워진다 — 요청에 길이가 없어도, 화면이 본 뒤 남이 바꾼 길이면 충돌이다(WD-1953 리뷰 후속).
   */
  private static boolean dropsOthersMaxLength(
      UpdateColumnRequest request,
      UpdateColumnRequest.Expected expected,
      DatasetColumnResponse current) {
    return request.dataType() != null
        && !"VARCHAR".equals(request.dataType())
        && "VARCHAR".equals(current.dataType())
        && !Objects.equals(expected.maxLength(), current.maxLength());
  }

  /** 요청에 실린 값도 화면이 본 값도 지금 값과 다른가. null 과 빈 글은 같다. */
  private static boolean overwritesOthersChange(Object requested, Object seen, Object current) {
    if (requested == null) {
      return false;
    }
    String now = Objects.toString(current, "");
    return !requested.toString().equals(now) && !Objects.toString(seen, "").equals(now);
  }

  /** 필드 수정 감사의 바뀐 항목 키 → 설명용 라벨(WD-463). */
  private static final Map<String, String> COLUMN_FIELD_LABELS =
      Map.of(
          "columnName", "필드명",
          "displayName", "표시 이름",
          "dataType", "데이터 타입",
          "maxLength", "길이",
          "isNullable", "NULL 허용",
          "isIndexed", "인덱스",
          "description", "설명",
          "isPrimaryKey", "기본 키");

  /**
   * 필드 수정 감사(WD-463). 저장값끼리 비교해 바뀐 항목 <b>이름</b>만 모은다 — 웹은 편집 폼의 칸을 함께 보내므로 요청과 비교하면 그대로인 항목도 센다. 바뀐
   * 것이 없으면 남기지 않는다. 표시 이름·설명 본문은 싣지 않고, 설명에는 바뀐 뒤의 필드 이름을 쓴다.
   */
  private void auditColumnUpdate(
      Long userId, DatasetResponse dataset, DatasetColumnResponse before) {
    DatasetColumnResponse after = columnRepository.findById(before.id()).orElse(null);
    if (after == null) {
      return;
    }
    List<String> changed = new ArrayList<>();
    if (!Objects.equals(before.columnName(), after.columnName())) changed.add("columnName");
    if (!Objects.equals(blankToNull(before.displayName()), blankToNull(after.displayName()))) {
      changed.add("displayName");
    }
    if (!Objects.equals(before.dataType(), after.dataType())) changed.add("dataType");
    if (!Objects.equals(before.maxLength(), after.maxLength())) changed.add("maxLength");
    if (before.isNullable() != after.isNullable()) changed.add("isNullable");
    if (before.isIndexed() != after.isIndexed()) changed.add("isIndexed");
    if (!Objects.equals(blankToNull(before.description()), blankToNull(after.description()))) {
      changed.add("description");
    }
    if (before.isPrimaryKey() != after.isPrimaryKey()) changed.add("isPrimaryKey");
    if (changed.isEmpty()) {
      return; // 실제 변경 없음 — 감사 생략
    }
    datasetAuditRecorder.record(
        userId,
        "UPDATE",
        dataset.id(),
        dataset.name(),
        "FIELD_UPDATE",
        "필드 수정: "
            + dataset.name()
            + "."
            + after.columnName()
            + " (바뀐 항목: "
            + DatasetAuditRecorder.changedLabels(changed, COLUMN_FIELD_LABELS)
            + ")",
        Map.of("columnId", after.id(), "columnName", after.columnName(), "changedFields", changed));
  }

  /**
   * 데이터셋의 기본 키 컬럼 집합을 한 번에 갱신한다.
   *
   * <p>복합 PK 의 경우 단일 컬럼별 PUT 으로는 중간 상태가 unique 하지 않아 실패하므로, 최종 PK 컬럼 ID 목록을 받아 트랜잭션 안에서 일괄 적용한다. 검증
   * 순서:
   *
   * <ol>
   *   <li>모든 PK 컬럼이 NOT NULL 인지 확인 (PK 는 nullable 불가)
   *   <li>데이터가 있을 경우 최종 PK 집합이 실제로 unique 한지 한 번에 검증
   *   <li>{@code dataset_column.is_primary_key} 일괄 갱신
   *   <li>unique index 재생성
   * </ol>
   */
  /** 행위자 없는 내부·테스트 경로 — 감사는 행위자 "system" 으로 남는다. 사용자 요청은 userId 를 받는 오버로드로 들어온다. */
  @Transactional
  public void updatePrimaryKeys(Long datasetId, List<Long> requestedPkIds) {
    updatePrimaryKeys(datasetId, requestedPkIds, null);
  }

  /** 기본 키 필드 집합을 바꾸고, 집합이 실제로 바뀌면 감사(WD-463, PRIMARY_KEY_CHANGE)를 남긴다. */
  @Transactional
  public void updatePrimaryKeys(Long datasetId, List<Long> requestedPkIds, Long userId) {
    DatasetResponse dataset =
        datasetRepository.findById(datasetId).orElseThrow(() -> new DatasetNotFoundException());
    rejectIfDocument(dataset.storageType(), "기본키 변경");

    // WD-531: 기본 키 인덱스를 다시 만드는(DROP·CREATE INDEX) 요청끼리, 그리고 필드 추가·삭제와 겹치면 교착이 났다 — 필드 목록을 읽기
    // 전에 필드 변경과 같은 데이터셋 행 잠금으로 직렬화한다.
    mappingReferenceService.lockForColumnChange(datasetId);
    // WD-670: 기본 키 인덱스 DDL 전 구조 잠금(행 잠금 바로 뒤).
    writeLock.lockStructure(dataset.tableName());

    List<Long> pkIds = requestedPkIds != null ? requestedPkIds : List.of();

    List<DatasetColumnResponse> allColumns = columnRepository.findByDatasetId(datasetId);
    java.util.Map<Long, DatasetColumnResponse> byId = new java.util.HashMap<>();
    for (DatasetColumnResponse c : allColumns) {
      byId.put(c.id(), c);
    }

    // 잘못된 컬럼 ID 검증
    List<DatasetColumnResponse> targetCols = new java.util.ArrayList<>();
    for (Long id : pkIds) {
      DatasetColumnResponse c = byId.get(id);
      if (c == null) {
        throw new IllegalArgumentException("이 데이터셋에 없는 필드입니다: " + id);
      }
      targetCols.add(c);
    }

    // 모든 PK 컬럼이 NOT NULL 이어야 한다
    for (DatasetColumnResponse c : targetCols) {
      if (c.isNullable()) {
        throw primaryKeyNullable(c.columnName());
      }
    }

    long rowCount = dataTableRowService.countRows(dataset.tableName());

    List<String> pkColumnNames =
        targetCols.stream().map(DatasetColumnResponse::columnName).toList();

    // 데이터 존재 시 최종 집합이 unique 한지 한 번에 검증
    if (rowCount > 0 && !pkColumnNames.isEmpty()) {
      if (!dataTableRowService.checkDataUniqueness(dataset.tableName(), pkColumnNames)) {
        throw new ColumnModificationException("기본 키를 설정할 수 없습니다. 데이터에 중복값이 존재합니다.");
      }
    }

    columnRepository.updatePrimaryKeys(datasetId, pkIds);
    dataTableService.recreatePrimaryKeyIndex(dataset.tableName(), pkColumnNames);

    // 감사(WD-463) — 기본 키 필드 집합이 실제로 바뀐 경우만. 필드 이름만 싣는다(PK 값은 실제 데이터라 싣지 않음).
    Set<String> beforePk =
        allColumns.stream()
            .filter(DatasetColumnResponse::isPrimaryKey)
            .map(DatasetColumnResponse::columnName)
            .collect(java.util.stream.Collectors.toSet());
    if (!beforePk.equals(new java.util.HashSet<>(pkColumnNames))) {
      String fields = pkColumnNames.isEmpty() ? "없음" : String.join("·", pkColumnNames);
      datasetAuditRecorder.record(
          userId,
          "UPDATE",
          datasetId,
          dataset.name(),
          "PRIMARY_KEY_CHANGE",
          "기본 키 변경: " + dataset.name() + " (기본 키: " + fields + ")",
          Map.of("primaryKeyColumns", pkColumnNames, "changedFields", List.of("isPrimaryKey")));
    }
  }

  /** 행위자 없는 내부·테스트 경로 — 감사는 행위자 "system" 으로 남는다. 사용자 요청은 userId 를 받는 오버로드로 들어온다. */
  @Transactional
  public void deleteColumn(Long datasetId, Long columnId) {
    deleteColumn(datasetId, columnId, null);
  }

  /** 필드를 삭제하고, 성공하면 감사(WD-463, FIELD_DELETE)를 남긴다 — 그 필드의 데이터가 사라지므로 action 은 DELETE. */
  @Transactional
  public void deleteColumn(Long datasetId, Long columnId, Long userId) {
    DatasetResponse dataset =
        datasetRepository.findById(datasetId).orElseThrow(() -> new DatasetNotFoundException());
    rejectIfDocument(dataset.storageType(), "컬럼 관리");

    // WD-186: 필드를 읽기 전에 매핑 저장과 직렬화하는 잠금을 잡는다 — 판정 직후 매핑 저장이 이 필드를 새로 연결하는 틈을 없앤다.
    mappingReferenceService.lockForColumnChange(datasetId);
    // WD-670: 필드 삭제 DDL 전 구조 잠금(행 잠금 바로 뒤) — 실행 중 SQL 스텝이 계획한 컬럼이 그 아래에서 사라지지 않게 한다.
    writeLock.lockStructure(dataset.tableName());

    DatasetColumnResponse column =
        columnRepository
            .findById(columnId)
            .orElseThrow(() -> new IllegalArgumentException("필드를 찾을 수 없습니다: " + columnId));

    Long columnDatasetId =
        columnRepository
            .findDatasetIdByColumnId(columnId)
            .orElseThrow(() -> new IllegalArgumentException("필드를 찾을 수 없습니다: " + columnId));

    if (!columnDatasetId.equals(datasetId)) {
      throw new IllegalArgumentException("이 데이터셋의 필드가 아닙니다: " + columnId);
    }

    List<DatasetColumnResponse> columns = columnRepository.findByDatasetId(datasetId);
    if (columns.size() <= 1) {
      throw new ColumnModificationException("데이터셋의 마지막 필드는 삭제할 수 없습니다.");
    }

    // WD-186: 이 데이터셋의 매핑(draft·active)이 쓰는 필드면 409 로 막는다. 그대로 지우면 매핑 탭은 없는 필드를 계속 보여 주고
    // 활성화는 400, 그래프 투영은 그 필드를 조용히 건너뛰어 노드 0개로 「성공」한다.
    mappingReferenceService.assertColumnUnused(datasetId, column.columnName());

    // 삭제 전에 검색 대상 여부를 잡아 둔다(삭제 후에는 컬럼 행이 없어 판정할 수 없다).
    boolean wasSearchField = searchColumnRepository.isSearchable(columnId);

    dataTableService.dropColumn(dataset.tableName(), column.columnName());
    columnRepository.deleteById(columnId);

    // 마지막 검색 대상 필드를 지웠으면 검색 탭에서 필드를 모두 해제한 것과 같게 즉시 끈다(상태 행 삭제 + 색인 테이블
    // DROP). 그대로 두면 다음 스윕 전까지 낡은 색인이 남는다. 검색 필드가 남아 있으면 config_hash 가 바뀌어 스윕이
    // 알아서 재색인하므로 손대지 않는다.
    if (wasSearchField && searchColumnRepository.findConfig(datasetId).isEmpty()) {
      searchIndexSettingsService.update(datasetId, List.of());
    }

    // Recreate PK index if deleted column was a PK column
    if (column.isPrimaryKey()) {
      List<DatasetColumnResponse> remainingColumns = columnRepository.findByDatasetId(datasetId);
      List<String> pkColumnNames =
          remainingColumns.stream()
              .filter(DatasetColumnResponse::isPrimaryKey)
              .map(DatasetColumnResponse::columnName)
              .toList();
      dataTableService.recreatePrimaryKeyIndex(dataset.tableName(), pkColumnNames);
    }

    // 컬럼 삭제 반영 (데이터셋은 남으므로 인덱스 갱신)
    reindexSearch(datasetId);

    // 감사(WD-463) — 행이 사라졌으므로 지우기 전에 읽어 둔 필드 이름으로 남긴다.
    datasetAuditRecorder.record(
        userId,
        "DELETE",
        datasetId,
        dataset.name(),
        "FIELD_DELETE",
        "필드 삭제: " + dataset.name() + "." + column.columnName(),
        Map.of("columnId", column.id(), "columnName", column.columnName()));
    tableGraphSync.request(datasetId);
  }

  /** 행위자 없는 내부·테스트 경로 — 감사는 행위자 "system" 으로 남는다. 사용자 요청은 userId 를 받는 오버로드로 들어온다. */
  @Transactional
  public void reorderColumns(Long datasetId, ReorderColumnsRequest request) {
    reorderColumns(datasetId, request, null);
  }

  /** 필드 순서를 바꾸고, 순서가 실제로 바뀌면 감사(WD-463, FIELD_REORDER)를 남긴다. */
  @Transactional
  public void reorderColumns(Long datasetId, ReorderColumnsRequest request, Long userId) {
    // WD-604: HTTP 요청은 Bean Validation 이 먼저 막지만, 검증을 거치지 않는 코드 경로에서도 NPE(500) 대신 같은 문구의 400 이 되게
    // 한다.
    if (request == null || request.columnIds() == null) {
      throw new IllegalArgumentException(ReorderColumnsRequest.COLUMN_IDS_REQUIRED_MESSAGE);
    }
    // WD-551·WD-566: 필드 목록을 읽기 전에 데이터셋 행을 잡아 같은 데이터셋의 순서 변경·필드 변경을 줄 세운다. 잠금 없이 두면 순서가 다른 두
    // 요청이 dataset_column 행을 서로 반대 순서로 UPDATE 해 교착(409)이 났다. WD-666: 잠금과 조회를 한 문장으로 하고(그 사이 삭제됐으면
    // 404), 모드는 NO KEY UPDATE 다 — 순서 변경은 데이터 테이블을 건드리지 않으므로 데이터 쓰기(KEY SHARE)를 막을 이유가 없고, 순서 변경·필드
    // 변경(FOR UPDATE)끼리는 여전히 충돌한다.
    DatasetWriteTarget dataset =
        datasetRepository
            .lockForColumnReorder(datasetId)
            .orElseThrow(() -> new DatasetNotFoundException());

    List<DatasetColumnResponse> existingColumns = columnRepository.findByDatasetId(datasetId);
    Set<Long> existingIds =
        existingColumns.stream()
            .map(DatasetColumnResponse::id)
            .collect(java.util.stream.Collectors.toSet());
    Set<Long> requestIds = new java.util.HashSet<>(request.columnIds());

    if (requestIds.size() != request.columnIds().size()) {
      throw new IllegalArgumentException("필드 순서 요청에 같은 필드가 두 번 들어 있습니다.");
    }
    if (!existingIds.equals(requestIds)) {
      throw new IllegalArgumentException("필드 순서 요청이 데이터셋의 필드 목록과 일치하지 않습니다.");
    }

    columnRepository.updateOrders(datasetId, request.columnIds());

    // 감사(WD-463) — 기존 순서(findByDatasetId 는 순서대로 읽는다)와 같으면 바뀐 것이 없어 남기지 않는다.
    List<Long> beforeOrder = existingColumns.stream().map(DatasetColumnResponse::id).toList();
    if (!beforeOrder.equals(request.columnIds())) {
      datasetAuditRecorder.record(
          userId,
          "UPDATE",
          datasetId,
          dataset.name(),
          "FIELD_REORDER",
          "필드 순서 변경: " + dataset.name(),
          Map.of("changedFields", List.of("columnOrder")));
    }
  }

  // =========================================================================
  // Phase 5.10: Dataset References (dataset-manager subagent 지원)
  // =========================================================================

  /**
   * 주어진 데이터셋을 참조하는 자원(파이프라인/저장 쿼리/차트/대시보드/Proactive Job/트리거)을 집계한다.
   *
   * <p>삭제 전 영향 범위 확인 용도로 사용된다. 각 카테고리별로 다음과 같이 참조를 판정한다.
   *
   * <ul>
   *   <li><b>Pipelines</b>: {@code pipeline_step.output_dataset_id} 또는 {@code
   *       pipeline_step_input.dataset_id} 가 주어진 datasetId 인 파이프라인. 동일 파이프라인이 양쪽에 등장해도 중복 제거된다.
   *   <li><b>Saved Queries</b>: {@code saved_query.dataset_id} 가 주어진 datasetId 이거나 SQL 본문이 이 테이블을
   *       읽는 저장 쿼리(WD-2081). 조회자가 볼 수 없는(남의 비공개) 것은 이름 없이 {@code hiddenSavedQueryCount} 로 개수만 싣는다.
   *   <li><b>Charts</b>: 위 저장 쿼리(볼 수 없는 것 포함)를 쓰는 차트(WD-2081). 가시성은 쿼리와 따로 차트의 것으로 판정해 {@code
   *       charts}·{@code hiddenChartCount} 로 나눈다.
   *   <li><b>Dashboards</b>: {@code dashboard_widget → chart → saved_query.dataset_id} 경로로 연결된
   *       대시보드. 현재 스키마상 dashboard/widget 자체에는 datasetId 가 없고, widget이 참조하는 chart의 saved_query를 통해
   *       간접적으로만 데이터셋과 연결된다. 저장 쿼리 SQL 본문이 이 테이블을 읽는 경우도 포함한다(WD-143). 조회자가 볼 수 없는(남의 비공개) 대시보드는 이름
   *       없이 {@code hiddenDashboardCount} 로 개수만 싣는다.
   *   <li><b>Proactive Jobs</b>: 현재 {@code proactive_job} 스키마는 datasetId 를 저장하지 않는다(채널/수신자/템플릿만
   *       저장). 따라서 이 메서드는 항상 빈 리스트를 반환한다. 추후 스키마가 datasetId 를 포함하게 되면 업데이트 필요.
   *   <li><b>Triggers</b>: {@code pipeline_trigger.trigger_type = 'DATASET_CHANGE'} 이고 {@code
   *       config} JSONB의 {@code datasetIds} 배열이 주어진 datasetId 를 포함하는 트리거. 이 참조는 FK가 아니라 JSONB 배열
   *       소속이므로 FK 참조와 달리 DB 제약으로 보호되지 않는다 — 데이터셋을 삭제해도 트리거는 고아로 남아 존재하지 않는 데이터셋 ID를 계속 폴링하게
   *       된다(#600).
   * </ul>
   *
   * <p>조회자에게 {@code analytics:read} 가 없으면 저장 쿼리·차트·대시보드는 모두 볼 수 없는 것으로 센다(WD-2081).
   *
   * <p>{@code totalCount} 는 위 참조 전부의 합이며 볼 수 없는 저장 쿼리·차트·대시보드도 센다.
   *
   * <p>참조와 별개로, 삭제와 함께 사라지는 AI 검수 대기 항목 수({@code pendingReviewItemCount}, WD-1819)도 싣는다.
   *
   * @param userId 조회자 — 볼 수 없는 저장 쿼리·차트·대시보드 이름을 가리는 데 쓴다
   */
  @Transactional(readOnly = true)
  public DatasetReferencesResponse getReferences(Long datasetId, Long userId) {
    // 1. 데이터셋 존재 검증: 참조 집계 쿼리를 실행하기 전에 404 조기 반환. 행 전체 대신 SQL 본문 참조 판정(WD-143)에 필요한
    //    물리 테이블 이름만 읽는다.
    String tableName =
        datasetRepository
            .findTableNameById(datasetId)
            .orElseThrow(() -> new DatasetNotFoundException());
    // WD-206: SQL 본문 대조는 테넌트 방언 기준 범위로 — 한 번 만들어 파이프라인·저장 쿼리·대시보드에 함께 쓴다.
    DatasetSqlReferenceMatcher.Scope sqlScope =
        DatasetSqlReferenceMatcher.scope(pipelineDataSchema, tableName);

    // 2. Pipelines: output_dataset_id 또는 pipeline_step_input.dataset_id 기준으로 조회. DISTINCT 로 중복 제거.
    List<DatasetReferencesResponse.ReferenceItem> pipelinesByFk =
        datasetReferenceRepository.findPipelinesByFk(datasetId);

    // 2-0. (WD-441) 이 데이터셋을 병합(MERGE) 적재 출력으로 쓰는 파이프라인 — 기본 키를 해제하면 매 실행 실패하는 대상이다.
    //      pipelines 의 부분집합이라 totalCount 에는 더하지 않는다.
    List<DatasetReferencesResponse.ReferenceItem> mergeOutputPipelines =
        datasetReferenceRepository.findMergeOutputPipelines(datasetId);

    // 2-1. (WD-143) 선언 입력 없이 SQL 스텝 본문으로만 이 테이블을 읽는 파이프라인 — FK 결과와 id 로 합친다.
    List<DatasetReferencesResponse.ReferenceItem> pipelines =
        mergeById(
            pipelinesByFk,
            findPipelinesBySqlText(sqlScope, tableName),
            DatasetReferencesResponse.ReferenceItem::id);

    // 2-2. (WD-2081) 저장 쿼리: dataset_id 가 이 데이터셋이거나 SQL 본문이 이 테이블을 읽는 것 — id 로 합친다.
    List<AnalyticsHit> queryHits =
        mergeById(
            datasetReferenceRepository.findSavedQueriesByFk(datasetId, userId),
            findSavedQueriesBySqlText(sqlScope, tableName, userId),
            AnalyticsHit::id);
    // 분석 조회 권한이 없으면 목록 API 가 막는 이름이 여기로 새지 않게 저장 쿼리·차트·대시보드를 모두 개수로만 알린다.
    boolean canReadAnalytics = permissionChecker.hasPermission(userId, "analytics:read");
    VisibleSplit savedQueries = splitByVisibility(queryHits, canReadAnalytics);

    // 2-3. (WD-2081) 그 쿼리를 쓰는 차트 — 볼 수 없는 쿼리의 차트도 삭제 영향을 받으므로 id 전부로 찾는다.
    VisibleSplit charts =
        splitByVisibility(
            datasetReferenceRepository.findChartsBySavedQueryIds(
                queryHits.stream().map(AnalyticsHit::id).toList(), userId),
            canReadAnalytics);

    // 3. Dashboards: dashboard → dashboard_widget → chart → saved_query.dataset_id 경로로 조회. 조회자
    // 가시성(본인 소유 또는
    //    공유)을 함께 읽어, 볼 수 없는 대시보드는 이름 대신 개수만 싣는다(WD-143 — 삭제 확인 창에 남의 비공개 대시보드 이름이 보이지 않게).
    List<AnalyticsHit> dashboardsByFk =
        datasetReferenceRepository.findDashboardsByFk(datasetId, userId);

    // 3-1. (WD-143) 화면 쿼리 편집기로 저장한 쿼리는 dataset_id 가 비어 있다(편집기가 보내지 않는다) — 저장 쿼리 SQL 본문이 이 테이블을
    //      참조하는 위젯의 대시보드도 찾아 FK 결과와 id 로 합친다. 이게 없으면 "쿼리→차트→대시보드" 로 쓰는 데이터셋이 확인 창에 안 잡힌다.
    VisibleSplit dashboards =
        splitByVisibility(
            mergeById(
                dashboardsByFk,
                findDashboardsBySqlText(sqlScope, tableName, userId),
                AnalyticsHit::id),
            canReadAnalytics);

    // 4. Proactive Jobs: 현재 스키마상 datasetId 연결이 없음 → 빈 리스트. (Phase 5.10 설계 문서 참조)
    List<DatasetReferencesResponse.ReferenceItem> proactiveJobs = List.of();

    // 5. Triggers (#600): pipeline_trigger 는 FK가 아니라 config JSONB의 datasetIds 배열로
    //    데이터셋을 감시한다. `config -> 'datasetIds' @> to_jsonb(datasetId)` 로 배열 포함 여부를
    //    검사한다 — 삭제 시 이 참조를 놓치면 트리거가 고아로 남아 존재하지 않는 데이터셋을 계속 폴링한다.
    List<DatasetReferencesResponse.TriggerReferenceItem> triggers =
        datasetReferenceRepository.findDatasetChangeTriggers(datasetId);

    // 6. AI 검수 대기 항목(WD-1819) — 삭제하면 함께 지워진다. 자원 참조가 아니라 totalCount 에는 더하지 않는다.
    int pendingReviewItemCount = reviewItemRepository.countPendingByDataset(datasetId);

    int totalCount =
        pipelines.size()
            + savedQueries.total()
            + charts.total()
            + dashboards.total()
            + proactiveJobs.size()
            + triggers.size();
    return new DatasetReferencesResponse(
        datasetId,
        pipelines,
        mergeOutputPipelines,
        savedQueries.items(),
        savedQueries.hiddenCount(),
        charts.items(),
        charts.hiddenCount(),
        dashboards.items(),
        dashboards.hiddenCount(),
        proactiveJobs,
        triggers,
        pendingReviewItemCount,
        totalCount);
  }

  /**
   * SQL 스텝 본문이 이 데이터셋 테이블을 참조하는 파이프라인(WD-143). 리포지토리가 {@code ILIKE '%테이블명%'} 으로 1차로 거른 후보를 관문과 같은
   * 파서로 실제 테이블 참조인지 확정한다 — 1차 거르기만으로는 {@code sales_2024}·문자열 리터럴·주석 안의 이름까지 걸린다. 스텝 본문은 저장 검증과 같은
   * 치환({{#N}}·{{last_run_at}})을 거쳐야 파싱된다.
   */
  private List<DatasetReferencesResponse.ReferenceItem> findPipelinesBySqlText(
      DatasetSqlReferenceMatcher.Scope scope, String tableName) {
    return datasetReferenceRepository.findPipelineSqlCandidates(tableName).stream()
        .filter(
            c ->
                DatasetSqlReferenceMatcher.references(
                    PipelineService.substituteStepReferencesForValidation(c.script()), scope))
        .map(c -> new DatasetReferencesResponse.ReferenceItem(c.id(), c.name()))
        .toList();
  }

  /**
   * 위젯 → 차트 → 저장 쿼리 SQL 본문이 이 데이터셋 테이블을 참조하는 대시보드(WD-143). 거르기·확정 방식은 {@link
   * #findPipelinesBySqlText} 와 같다. 가시성은 FK 경로와 같은 조건으로 함께 읽어 호출부가 이름을 가린다.
   */
  private List<AnalyticsHit> findDashboardsBySqlText(
      DatasetSqlReferenceMatcher.Scope scope, String tableName, Long userId) {
    return datasetReferenceRepository.findDashboardSqlCandidates(tableName, userId).stream()
        .filter(c -> DatasetSqlReferenceMatcher.references(c.sqlText(), scope))
        .map(DatasetReferenceRepository.DashboardSqlCandidate::hit)
        .toList();
  }

  /** SQL 본문이 이 데이터셋 테이블을 참조하는 저장 쿼리(WD-2081). 거르기·확정 방식은 {@link #findPipelinesBySqlText} 와 같다. */
  private List<AnalyticsHit> findSavedQueriesBySqlText(
      DatasetSqlReferenceMatcher.Scope scope, String tableName, Long userId) {
    return datasetReferenceRepository.findSavedQuerySqlCandidates(tableName, userId).stream()
        .filter(c -> DatasetSqlReferenceMatcher.references(c.sqlText(), scope))
        .map(DatasetReferenceRepository.SavedQuerySqlCandidate::hit)
        .toList();
  }

  /** 참조 목록을 이름을 보일 것과 개수만 알릴 것으로 나눈 결과. */
  private record VisibleSplit(
      List<DatasetReferencesResponse.ReferenceItem> items, int hiddenCount) {
    int total() {
      return items.size() + hiddenCount;
    }
  }

  /** 볼 수 있는 것만 이름을 싣고 나머지는 개수로 센다 — 분석 조회 권한이 없으면 모두 개수로만. */
  private static VisibleSplit splitByVisibility(List<AnalyticsHit> hits, boolean canReadAnalytics) {
    List<DatasetReferencesResponse.ReferenceItem> items =
        hits.stream()
            .filter(h -> canReadAnalytics && h.visible())
            .map(h -> new DatasetReferencesResponse.ReferenceItem(h.id(), h.name()))
            .toList();
    return new VisibleSplit(items, hits.size() - items.size());
  }

  /** FK 결과와 SQL 본문 결과를 id 로 중복 제거해 합친다 — 기존 응답처럼 id 오름차순. */
  private static <T> List<T> mergeById(List<T> byFk, List<T> bySql, Function<T, Long> id) {
    java.util.Map<Long, T> merged = new java.util.TreeMap<>();
    byFk.forEach(i -> merged.putIfAbsent(id.apply(i), i));
    bySql.forEach(i -> merged.putIfAbsent(id.apply(i), i));
    return new ArrayList<>(merged.values());
  }

  // --- Phase 6-1: Status ---

  /** 상태 저장 편집 충돌 안내 문구(WD-1914) — 웹은 이 문구를 그대로 보인다. */
  static final String STATUS_CONFLICT_MESSAGE =
      "이 데이터셋의 상태나 노트가 다른 곳에서 변경되었습니다. 바뀐 내용을 확인한 뒤 다시 저장하세요.";

  /**
   * 데이터셋 상태·상태 노트 저장.
   *
   * <p>편집 충돌 보호(WD-1914): 요청에 {@code expected}(화면이 본 상태·노트)가 있으면 행 잠금 뒤 읽은 지금 값과 비교해 다르면 409
   * EDIT_CONFLICT 로 거부한다. 수정 시각이 아닌 값을 비교하는 이유: 상태 저장은 updated_at 을 갱신하지 않아 시각으로는 충돌이 안 잡히고,
   * statusUpdatedAt 은 상태를 한 번도 바꾸지 않은 데이터셋에서 null 이다.
   */
  @Transactional
  public DatasetDetailResponse updateStatus(Long id, UpdateStatusRequest request, Long userId) {
    if (request.status() == null || !VALID_STATUSES.contains(request.status())) {
      throw new IllegalArgumentException(
          "Invalid status. Must be one of: NONE, CERTIFIED, DEPRECATED");
    }

    // 행 잠금(없으면 404)을 먼저 잡고 저장 전 값을 읽는다(WD-1914) — 동시 저장 둘이 같은 기준으로 통과하지 못한다. 잠금 전에는 읽지 않는다:
    // MyBatis 로컬 캐시(SESSION)가 남아, 잠금을 기다리는 동안 남이 커밋한 값 대신 잠금 전 값을 다시 돌려준다.
    datasetRepository.lockUpdatedAtById(id).orElseThrow(() -> new DatasetNotFoundException());
    DatasetResponse before =
        datasetRepository.findById(id).orElseThrow(() -> new DatasetNotFoundException());
    requireExpectedStatus(request, before);

    datasetRepository.updateStatus(id, request.status(), request.note(), userId);
    auditStatusChange(userId, before, request);
    return getDatasetById(id, userId);
  }

  /** 화면이 본 상태·노트가 지금 값과 다르면 409(WD-1914). 기준이 없으면 비교하지 않는다. */
  private static void requireExpectedStatus(UpdateStatusRequest request, DatasetResponse current) {
    UpdateStatusRequest.Expected expected = request.expected();
    if (expected == null) {
      return;
    }
    // 지금 값이 저장하려는 값과 같으면 덮어도 잃는 것이 없다 — 응답만 잃고 다시 누른 저장을 남의 변경으로 알리지 않는다
    if (sameStatusValues(request.status(), request.note(), current)) {
      return;
    }
    if (!sameStatusValues(expected.status(), expected.note(), current)) {
      throw new EditConflictException(STATUS_CONFLICT_MESSAGE);
    }
  }

  /** 상태·노트가 지금 저장된 값과 같은가 — 상태 null 은 「없음」, 노트는 빈 글과 null 이 같다. */
  private static boolean sameStatusValues(String status, String note, DatasetResponse current) {
    return Objects.equals(statusOrNone(status), statusOrNone(current.status()))
        && Objects.equals(blankToNull(note), blankToNull(current.statusNote()));
  }

  /** 상태 null 은 「없음」(NONE)이다. */
  private static String statusOrNone(String status) {
    return status == null ? "NONE" : status;
  }

  /** 데이터셋 상태 값 → 설명용 라벨(WD-463). 웹 목록 필터의 라벨과 같다. */
  private static final Map<String, String> STATUS_LABELS =
      Map.of("NONE", "없음", "CERTIFIED", "인증됨", "DEPRECATED", "사용 중단");

  /**
   * 데이터셋 상태 변경 감사(WD-463, STATUS_CHANGE). 상태나 상태 메모가 실제로 바뀐 경우만 남긴다. 상태는 정해진
   * 값(NONE·CERTIFIED·DEPRECATED)이라 이전·이후 값을 싣고, 상태 메모는 자유 입력 글이라 「바뀌었다」는 항목 이름만 싣는다.
   */
  private void auditStatusChange(Long userId, DatasetResponse before, UpdateStatusRequest request) {
    String beforeStatus = statusOrNone(before.status());
    List<String> changed = new ArrayList<>();
    if (!beforeStatus.equals(request.status())) changed.add("status");
    if (!Objects.equals(blankToNull(before.statusNote()), blankToNull(request.note()))) {
      changed.add("statusNote");
    }
    if (changed.isEmpty()) {
      return; // 실제 변경 없음 — 감사 생략
    }
    String detail =
        changed.contains("status")
            ? STATUS_LABELS.getOrDefault(beforeStatus, beforeStatus)
                + " → "
                + STATUS_LABELS.getOrDefault(request.status(), request.status())
            : "바뀐 항목: 상태 메모";
    Map<String, Object> extra = new LinkedHashMap<>();
    extra.put("previousStatus", beforeStatus);
    extra.put("status", request.status());
    extra.put("changedFields", changed);
    datasetAuditRecorder.record(
        userId,
        "STATUS_CHANGE",
        before.id(),
        before.name(),
        "STATUS_CHANGE",
        "데이터셋 상태 변경: " + before.name() + " (" + detail + ")",
        extra);
  }

  // =========================================================================
  // Phase 3: Clone/Copy Dataset
  // =========================================================================

  @Transactional
  public DatasetDetailResponse cloneDataset(
      Long sourceId, CloneDatasetRequest request, Long userId) {
    // 1. Fetch source dataset with columns
    DatasetResponse sourceDataset =
        datasetRepository.findById(sourceId).orElseThrow(() -> new DatasetNotFoundException());
    // DOCUMENT 데이터셋은 동적 테이블이 없어 복제 시 phantom 테이블이 생기므로 Phase 1 에서는 거부한다.
    rejectIfDocument(sourceDataset.storageType(), "복제");

    List<DatasetColumnResponse> sourceColumns = columnRepository.findByDatasetId(sourceId);

    // 2. Validate new names don't already exist
    // 새 테이블명 검증은 중복 검사보다 먼저다(생성 경로와 같은 이유).
    dataTableService.validateNewTableName(request.tableName());
    requireUnusedNameAndTableName(request.name(), request.tableName());

    // 3. Create new dataset record
    String description =
        request.description() != null ? request.description() : sourceDataset.description();
    CreateDatasetRequest createRequest =
        new CreateDatasetRequest(
            request.name(),
            request.tableName(),
            description,
            sourceDataset.category() != null ? sourceDataset.category().id() : null,
            sourceDataset.storageType(),
            sourceDataset.originType(),
            List.of(), // columns will be added separately
            null // sourcePipelineStepId — cloned datasets are not auto-generated
            );
    DatasetResponse newDataset = datasetRepository.save(createRequest, userId);

    // 보안 등급: 사본은 원본 등급·허용 목록을 상속한다(스펙 §4.5 clone). 기본 등급으로 두면 기밀 데이터가 내부로 새어 나간다.
    datasetSecurityService.inheritFromSource(sourceId, newDataset.id(), userId);

    // 4. Copy column definitions
    List<DatasetColumnRequest> columnRequests = new ArrayList<>();
    for (DatasetColumnResponse col : sourceColumns) {
      DatasetColumnRequest colReq =
          new DatasetColumnRequest(
              col.columnName(),
              col.displayName(),
              col.dataType(),
              col.maxLength(),
              col.isNullable(),
              col.isIndexed(),
              col.description(),
              col.isPrimaryKey());
      columnRequests.add(colReq);
    }
    withColumnNameUniqueAs409(() -> columnRepository.saveBatch(newDataset.id(), columnRequests));

    // 5. Clone table data or create empty schema
    List<String> userColumnNames =
        sourceColumns.stream().map(DatasetColumnResponse::columnName).toList();

    if (request.includeData()) {
      dataTableService.cloneTable(
          sourceDataset.tableName(), request.tableName(), userColumnNames, sourceColumns);

      // Recreate indexes
      for (DatasetColumnResponse col : sourceColumns) {
        if (col.isIndexed()) {
          dataTableService.setColumnIndex(
              request.tableName(), col.columnName(), true, col.dataType());
        }
      }

      // Recreate PK unique index
      List<String> pkColumnNames =
          sourceColumns.stream()
              .filter(DatasetColumnResponse::isPrimaryKey)
              .map(DatasetColumnResponse::columnName)
              .toList();
      if (!pkColumnNames.isEmpty()) {
        dataTableService.recreatePrimaryKeyIndex(request.tableName(), pkColumnNames);
      }
    } else {
      dataTableService.createTable(request.tableName(), columnRequests);
    }

    // 6. Copy tags if requested
    if (request.includeTags()) {
      List<String> sourceTags = tagRepository.findByDatasetId(sourceId);
      for (String tag : sourceTags) {
        tagRepository.insert(newDataset.id(), tag, userId);
      }
    }

    // 7. 신규 데이터셋(컬럼·태그 적재 완료) 검색 인덱스 갱신
    reindexSearch(newDataset.id());

    // 8. Return full detail response
    return getDatasetById(newDataset.id(), userId);
  }
}
