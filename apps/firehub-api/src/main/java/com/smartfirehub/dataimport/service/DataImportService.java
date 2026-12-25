package com.smartfirehub.dataimport.service;

import com.smartfirehub.audit.dto.AuditLogResponse;
import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.dataimport.dto.*;
import com.smartfirehub.dataimport.exception.ConcurrentImportException;
import com.smartfirehub.dataimport.exception.FileUnreadableException;
import com.smartfirehub.dataimport.exception.ImportNotFoundException;
import com.smartfirehub.dataimport.exception.ImportProcessingException;
import com.smartfirehub.dataimport.exception.InvalidFileHeaderException;
import com.smartfirehub.dataimport.exception.UnsupportedFileTypeException;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.service.DataExceptionTranslator;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.service.DatasetDataWriteLock;
import com.smartfirehub.file.service.StoredFileNames;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.platformdb.PlatformDbErrors;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.transaction.AfterCommitRunner;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.job.service.AsyncJobService;
import com.smartfirehub.notification.service.NotificationService;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.jobrunr.jobs.annotations.Job;
import org.jobrunr.scheduling.JobScheduler;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
@Slf4j
public class DataImportService {

  // previewImport/validateImport 스트리밍 파싱 시 배치 크기.
  // 배치 단위로 파싱+검증하여 전체 행을 한 번에 메모리에 적재하지 않는다(400MB xlsb preview/validate OOM 해소, #7).
  // 패키지 공개: 배치 경계를 넘는 파일을 만드는 테스트가 같은 값을 참조한다.
  static final int BATCH_SIZE = 2000;

  // 임포트 감사 설명 머리말 — 다른 감사 기록(「데이터셋 생성: …」)처럼 한국어로 남긴다(WD-394).
  static final String IMPORT_AUDIT_PREFIX = "파일 임포트: ";

  // 사전 검증 샘플 크기 — 전량 검증(임포트 잡)이 아닌, 스키마/매핑 빠른 확인용 앞 N행.
  private static final int SAMPLE_VALIDATION_ROWS = 200;

  /**
   * 스트리밍 검증(Pass1) 중 fail-fast 중단을 위한 내부 신호용 예외. 오류가 하나라도 나오면 즉시 던져 부분 적재를 방지한다 (Task2: 검증→삽입 2단계
   * 분리). RuntimeException을 상속해 REPLACE(PK 無) 트랜잭션 람다의 rethrow 분기를 그대로 통과하고 트랜잭션 롤백을 유발한다. 스택트레이스는
   * 불필요하므로 생성 비용을 없앤다.
   */
  private static final class ValidationAbortException extends RuntimeException {
    ValidationAbortException() {
      super(null, null, false, false);
    }
  }

  private final DatasetRepository datasetRepository;
  private final DatasetColumnRepository columnRepository;
  private final DataTableService dataTableService;
  private final DataTableRowService dataTableRowService;
  private final FileParserService fileParserService;
  private final DataValidationService validationService;
  private final ColumnMappingService columnMappingService;
  private final AuditLogService auditLogService;
  private final JobScheduler jobScheduler;
  private final ObjectMapper objectMapper;
  private final AsyncJobService asyncJobService;
  private final NotificationService notificationService;

  /** 데이터 테이블 쓰기 공용 잠금(WD-666) — 대상 테이블에 닿는 트랜잭션의 첫 문장으로 데이터셋 행을 잡는다. */
  private final DatasetDataWriteLock writeLock;

  /** DB 오류 판정 창구 — 진행 중 임포트 인덱스 충돌을 벤더 중립으로 알아본다(WD-486). */
  private final PlatformDbErrors platformDbErrors;

  /** 적재한 데이터셋의 그래프 반영 등록(WD-1833). */
  private final TableGraphSyncRequester tableGraphSync;

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportPreviewResponse previewImport(Long datasetId, MultipartFile file) throws Exception {
    return previewImport(datasetId, file, ParseOptions.defaults());
  }

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportPreviewResponse previewImport(
      Long datasetId, MultipartFile file, ParseOptions parseOptions) throws Exception {
    return previewImport(datasetId, file, parseOptions, false);
  }

  /**
   * 데이터셋 임포트 미리보기. {@code partial=true}는 프론트가 대용량 CSV의 앞부분만 잘라 전송한 경우로, 파일 끝이 잘려 있다. 이때 전체
   * 행수(countRows)는 잘린 마지막 행이 열린 따옴표로 끝나면 예외를 던질 수 있고 값도 부정확하므로 계산을 건너뛴다(totalRows=-1). totalRows는
   * 미리보기 UI에서 사용되지 않으며, 실제 전체 행수는 검증/임포트 시점에 전체 파일로 확정된다.
   */
  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportPreviewResponse previewImport(
      Long datasetId, MultipartFile file, ParseOptions parseOptions, boolean partial)
      throws Exception {
    // Validate dataset exists
    datasetRepository
        .findById(datasetId)
        .orElseThrow(() -> new IllegalArgumentException(DatasetNotFoundException.MESSAGE));

    // Validate file type
    String originalFilename = file.getOriginalFilename();
    if (originalFilename == null || originalFilename.isEmpty()) {
      throw new UnsupportedFileTypeException(UnsupportedFileTypeException.FILE_NAME_REQUIRED);
    }

    String fileType = getFileType(originalFilename);
    // XLS(레거시 바이너리 포맷)/XLSB(바이너리 XLSX)도 XLSX와 동일한 스트리밍 파서로 처리 가능하므로 허용
    if (!fileType.equals("csv")
        && !fileType.equals("xlsx")
        && !fileType.equals("xls")
        && !fileType.equals("xlsb")) {
      throw new UnsupportedFileTypeException(UnsupportedFileTypeException.UNSUPPORTED_EXTENSION);
    }

    // MultipartFile을 임시 파일로 1회 spill 후 Path 기반 파서로 3회 모두 재사용한다.
    // 기존에는 file.getInputStream()을 3번(헤더/샘플/카운트) 호출했는데, Excel은 매 호출마다
    // 전체를 다시 읽어들여 400MB급 xlsb에서 미리보기만으로도 OOM이 발생했다(#7 실제 신고 케이스).
    // Path 오버로드는 Excel도 File 기반(랜덤액세스)으로 열어 매번 새로 메모리에 적재하지 않는다.
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-imports");
    Files.createDirectories(tempDir);
    Path tempFile = Files.createTempFile(tempDir, "preview-", "." + fileType);
    try {
      file.transferTo(tempFile.toFile());

      // 엑셀이면 시트 목록과 읽을 시트(기본: 첫 번째 보이는 시트)를 먼저 정한다(WD-253). 지정한 시트가 없거나 보이는 시트가 없으면 여기서
      // 400 으로 끝난다. CSV 는 SheetSelection.NONE(둘 다 null). 아래 헤더·샘플·행 수도 같은 parseOptions(sheetName)로
      // 같은 규칙을 거쳐 이 시트를 읽는다.
      ExcelStreamingParser.SheetSelection sheetSelection =
          fileParserService.describeSheets(tempFile, fileType, parseOptions);

      List<String> headers = fileParserService.parseHeaders(tempFile, fileType, parseOptions);

      // 엑셀 오류 셀은 파서가 검증용 표식으로 넘긴다 — 미리보기에는 엑셀이 보여 주는 모양(#DIV/0!)으로 바꿔 보인다(WD-252).
      List<Map<String, String>> sampleRows =
          fileParserService.parseSampleRows(tempFile, fileType, 5, parseOptions).stream()
              .map(DataImportService::toDisplayRow)
              .toList();

      // partial 미리보기는 파일 끝이 잘려 있어 전체 행수를 셀 수 없다(위 Javadoc 참고).
      int totalRows = partial ? -1 : fileParserService.countRows(tempFile, fileType, parseOptions);

      // Get dataset columns
      List<DatasetColumnResponse> columns = columnRepository.findByDatasetId(datasetId);

      // Suggest mappings
      List<ColumnMappingDto> suggestedMappings =
          columnMappingService.suggestMappings(headers, columns);

      return new ImportPreviewResponse(
          headers,
          sampleRows,
          suggestedMappings,
          totalRows,
          sheetSelection.selectedName(),
          sheetSelection.sheets());
    } finally {
      // 미리보기 완료 후 임시 파일 정리 — 누적 방지
      Files.deleteIfExists(tempFile);
    }
  }

  /**
   * 미리보기 행의 엑셀 오류 셀 표식을 표시 문자열로 바꾸고, 너무 긴 값은 표시용으로 자른다(WD-612). 순서·null 값은 그대로 둔다.
   *
   * <p>샘플은 화면에 보여 주기만 하므로 자른 값이 매핑·검증·적재에 영향을 주지 않는다(실제 임포트는 원본 값을 다시 읽는다).
   */
  private static Map<String, String> toDisplayRow(Map<String, String> row) {
    Map<String, String> display = new LinkedHashMap<>();
    row.forEach(
        (k, v) -> display.put(k, truncateForPreview(LegacyExcelDataFormatter.toDisplay(v))));
    return display;
  }

  /**
   * 미리보기 샘플 값이 {@link ImportFileLimits#MAX_PREVIEW_VALUE_LENGTH} 자를 넘으면 앞부분만 남기고 말줄임표(…)를
   * 붙인다(WD-612). 긴 본문·GeoJSON 셀 때문에 미리보기 응답이 파일 크기만큼 커지지 않게 한다. 자르는 자리가 서로게이트 쌍(이모지 등) 한가운데면 한 글자
   * 앞에서 잘라 깨진 문자를 만들지 않는다.
   */
  static String truncateForPreview(String value) {
    if (value == null || value.length() <= ImportFileLimits.MAX_PREVIEW_VALUE_LENGTH) return value;
    int end = ImportFileLimits.MAX_PREVIEW_VALUE_LENGTH;
    if (Character.isHighSurrogate(value.charAt(end - 1))) end--;
    return value.substring(0, end) + "…";
  }

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportValidateResponse validateImport(
      Long datasetId, MultipartFile file, List<ColumnMappingEntry> mappings) throws Exception {
    return validateImport(datasetId, file, mappings, ParseOptions.defaults());
  }

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportValidateResponse validateImport(
      Long datasetId,
      MultipartFile file,
      List<ColumnMappingEntry> mappings,
      ParseOptions parseOptions)
      throws Exception {
    // null 항목·fileColumn 없는 항목은 검증 중 NPE(500)·빈 값 적재로 이어지므로 파일을 저장하기 전에 400 으로 거부한다(WD-608).
    ColumnMappingEntry.requireComplete(mappings);

    // Validate dataset exists
    datasetRepository
        .findById(datasetId)
        .orElseThrow(() -> new IllegalArgumentException(DatasetNotFoundException.MESSAGE));

    // Validate file type
    String originalFilename = file.getOriginalFilename();
    if (originalFilename == null || originalFilename.isEmpty()) {
      throw new UnsupportedFileTypeException(UnsupportedFileTypeException.FILE_NAME_REQUIRED);
    }

    String fileType = getFileType(originalFilename);
    // XLS(레거시 바이너리 포맷)/XLSB(바이너리 XLSX)도 XLSX와 동일한 스트리밍 파서로 처리 가능하므로 허용
    if (!fileType.equals("csv")
        && !fileType.equals("xlsx")
        && !fileType.equals("xls")
        && !fileType.equals("xlsb")) {
      throw new UnsupportedFileTypeException(UnsupportedFileTypeException.UNSUPPORTED_EXTENSION);
    }

    // Get dataset columns
    List<DatasetColumnResponse> columns = columnRepository.findByDatasetId(datasetId);

    // 앞 200행만 파싱해 스키마/매핑을 빠르게 검사한다(전량 검증은 임포트 잡이 담당).
    // countRows/전량 parseStreaming을 제거해 512MB 파일에서도 O(샘플)로 즉시 응답한다.
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-imports");
    Files.createDirectories(tempDir);
    Path tempFile = Files.createTempFile(tempDir, "validate-", "." + fileType);
    try {
      file.transferTo(tempFile.toFile());

      // 임포트 시작과 같은 규칙 — 빈 이름 열이 서로 덮어써지거나(WD-369) 가져올 열이 하나도 없으면(WD-1941) 400 으로 거절한다.
      requireImportableColumns(tempFile, fileType, parseOptions, mappings, columns);

      List<Map<String, String>> sample =
          fileParserService.parseSampleRows(
              tempFile, fileType, SAMPLE_VALIDATION_ROWS, parseOptions);

      // 임포트 잡 배치 검증과 동일한 로직 재사용. rowIndexBase=0 (샘플은 파일 선두).
      List<ValidationErrorDetail> errors;
      int validCount;
      int errorCount;
      int roundedDecimalValues;
      if (mappings != null && !mappings.isEmpty()) {
        DataValidationService.ValidationResultWithDetails vr =
            validationService.validateWithMapping(sample, columns, mappings, 0);
        errors = vr.errors();
        validCount = vr.validCount();
        errorCount = vr.errorCount();
        roundedDecimalValues = vr.roundedDecimalCount();
      } else {
        DataValidationService.ValidationResult vr = validationService.validate(sample, columns, 0);
        // ValidationResult.errors()는 List<String>이므로 상세 필드로 매핑 불가 → 상세 없음 처리.
        // (매핑 없는 경로는 기존에도 상세 컬럼 정보를 제공하지 않음)
        errors = List.of();
        validCount = vr.validCount();
        errorCount = vr.errorCount();
        roundedDecimalValues = vr.roundedDecimalCount();
      }

      return new ImportValidateResponse(
          sample.size(), validCount, errorCount, true, errors, roundedDecimalValues);
    } finally {
      // 검증 완료 후 임시 파일 정리 — 누적 방지
      Files.deleteIfExists(tempFile);
    }
  }

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportStartResponse importFile(
      Long datasetId,
      MultipartFile file,
      List<ColumnMappingEntry> mappings,
      Long userId,
      String username,
      String ipAddress,
      String userAgent)
      throws Exception {
    return importFile(
        datasetId,
        file,
        mappings,
        userId,
        username,
        ipAddress,
        userAgent,
        ParseOptions.defaults(),
        ImportMode.APPEND);
  }

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportStartResponse importFile(
      Long datasetId,
      MultipartFile file,
      List<ColumnMappingEntry> mappings,
      Long userId,
      String username,
      String ipAddress,
      String userAgent,
      ParseOptions parseOptions)
      throws Exception {
    return importFile(
        datasetId,
        file,
        mappings,
        userId,
        username,
        ipAddress,
        userAgent,
        parseOptions,
        ImportMode.APPEND);
  }

  // 메서드 레벨 트랜잭션을 두지 않는다 — 리포지토리가 자기 트랜잭션을 열어 GUC 를 보장하고,
  // 여기서 감싸면 파일 전송/외부 저장이 DB 커넥션을 잡은 채로 진행된다.
  public ImportStartResponse importFile(
      Long datasetId,
      MultipartFile file,
      List<ColumnMappingEntry> mappings,
      Long userId,
      String username,
      String ipAddress,
      String userAgent,
      ParseOptions parseOptions,
      ImportMode importMode)
      throws Exception {
    // 불완전한 매핑은 잡을 만들기 전에 400 으로 거부한다(WD-608) — 잡으로 넘기면 201 접수 뒤 실패로 끝나 사유를 잡 상태에서 찾아야 한다.
    ColumnMappingEntry.requireComplete(mappings);

    // Validate dataset exists
    datasetRepository
        .findById(datasetId)
        .orElseThrow(() -> new IllegalArgumentException(DatasetNotFoundException.MESSAGE));

    // Validate file type
    String originalFilename = file.getOriginalFilename();
    if (originalFilename == null || originalFilename.isEmpty()) {
      throw new UnsupportedFileTypeException(UnsupportedFileTypeException.FILE_NAME_REQUIRED);
    }

    String fileType = getFileType(originalFilename);
    // XLS(레거시 바이너리 포맷)/XLSB(바이너리 XLSX)도 XLSX와 동일한 스트리밍 파서로 처리 가능하므로 허용
    if (!fileType.equals("csv")
        && !fileType.equals("xlsx")
        && !fileType.equals("xls")
        && !fileType.equals("xlsb")) {
      throw new UnsupportedFileTypeException(UnsupportedFileTypeException.UNSUPPORTED_EXTENSION);
    }

    long fileSize = file.getSize();
    String upperFileType = fileType.toUpperCase(Locale.ROOT);
    // 잡에 보존하는 원본 이름은 255 코드포인트까지 자른다 — 업로드 공용 규칙(서로게이트 쌍을 가르지 않고 확장자를 살림, WD-610).
    String safeFileName = StoredFileNames.displayName(originalFilename);

    // 이미 진행 중인 가져오기가 있으면 업로드 전체를 디스크에 쓰기 전에 바로 409 로 끝낸다. 여기서 통과해도 동시에 들어온 요청은
    // 아래 createJob 의 partial unique index 가 최종으로 막는다(이 확인은 큰 파일을 헛되이 저장하지 않으려는 빠른 길일 뿐이다).
    String datasetKey = String.valueOf(datasetId);
    if (asyncJobService.hasActiveJob("IMPORT", "dataset", datasetKey)) {
      throw new ConcurrentImportException(CONCURRENT_IMPORT_MESSAGE);
    }

    // Save file to temp location for Jobrunr processing
    // 잡 행을 만들기 전에 저장한다 — 아래 시트 사전 확인(WD-253)이 파일을 읽어야 하고, 잡 행을 만든 뒤 400 으로 끝나면
    // 활성 잡이 남아 이 데이터셋의 다음 가져오기가 모두 409 로 막힌다.
    Path tempDir = Path.of(System.getProperty("java.io.tmpdir"), "firehub-imports");
    Files.createDirectories(tempDir);
    Path tempFile = Files.createTempFile(tempDir, "import-", "." + fileType);

    // 저장·시트 확인·잡 생성이 실패하면 잡이 없으니 저장한 파일은 쓰일 일이 없다 — 아래 catch 에서 지운다(업로드 크기만 한 파일이 tmp 에
    // 쌓이지 않게).
    String jobId;
    try {
      file.transferTo(tempFile.toFile());

      // 엑셀이면 잡을 만들기 전에 읽을 시트를 정한다(WD-253) — 시트를 지정했든(없는 이름) 안 했든(보이는 시트 없음) 미리보기와 같은
      // 한국어 400 으로 바로 돌려준다. 잡으로 넘기면 「진행 중」 잡이 잠깐 생겼다가 실패로 끝나 화면·AI 가 실패 이유를 잡 상태에서 따로
      // 찾아야 한다. 워크북 머리만 읽어 싸다.
      if (!"csv".equals(fileType)) {
        fileParserService.describeSheets(tempFile, fileType, parseOptions);
      }

      // 헤더·매핑 규칙(WD-369 빈 이름 열, WD-1941 맞는 열 없음)을 잡을 만들기 전에 확인한다 — 잡으로 넘기면 「진행 중」 잡이 생겼다가
      // 실패로 끝나 사유를 잡 상태에서 따로 찾아야 한다. 여기서 던지면 아래 catch 가 저장한 파일을 지운다.
      requireImportableColumns(
          tempFile, fileType, parseOptions, mappings, columnRepository.findByDatasetId(datasetId));

      // Create async job — partial unique index enforces one active import per dataset atomically
      jobId =
          asyncJobService.createJob(
              "IMPORT",
              "dataset",
              datasetKey,
              userId,
              Map.of(
                  "fileName",
                  safeFileName,
                  "fileSize",
                  fileSize,
                  "fileType",
                  upperFileType,
                  "importMode",
                  importMode.name()));
    } catch (DataIntegrityViolationException e) {
      Files.deleteIfExists(tempFile);
      // 409 응답 메시지. 프론트가 자체 한국어 문구를 쓰긴 하지만, API를 직접 쓰는 경로(ai-agent·외부 호출)에도
      // 그대로 노출되므로 저장소의 한국어 예외 메시지 관행에 맞춘다(#309).
      throw new ConcurrentImportException(CONCURRENT_IMPORT_MESSAGE);
    } catch (Exception e) {
      Files.deleteIfExists(tempFile);
      throw e;
    }

    // Extract to local variables for Jobrunr lambda serialization
    String filePath = tempFile.toString();

    // Save mappings to temp file if provided
    String mappingsPath = "";
    if (mappings != null && !mappings.isEmpty()) {
      Path mappingsTempFile = Files.createTempFile(tempDir, "mappings-", ".json");
      String mappingsJson = objectMapper.writeValueAsString(mappings);
      Files.writeString(mappingsTempFile, mappingsJson);
      mappingsPath = mappingsTempFile.toString();
    }

    // Save parseOptions to temp file for Jobrunr serialization
    Path parseOptsTempFile = Files.createTempFile(tempDir, "parseopts-", ".json");
    Files.writeString(parseOptsTempFile, objectMapper.writeValueAsString(parseOptions));
    String parseOptsPath = parseOptsTempFile.toString();

    // Extract to local variables for lambda
    String finalMappingsPath = mappingsPath;
    // Use String for importMode so Jobrunr can serialize it without enum class issues
    String importModeName = importMode.name();
    // 배경 잡에는 요청 스코프의 테넌트가 승계되지 않으므로 페이로드에 실어 보낸다.
    long tenantId = TenantContext.require();

    // Enqueue Jobrunr job
    // JobRunr StorageProvider 는 DataSource 에서 자기 커넥션을 직접 얻어(DataSourceUtils 를
    // 거치지 않음) 이 메서드의 스프링 트랜잭션에 합류하지 않는다. 즉 방금 만든 async_job 행이 이
    // 트랜잭션의 커밋 전에는 다른 커넥션(백그라운드 워커)에 보이지 않을 수 있는데, 워커가 커밋보다
    // 먼저 잡을 집어가면 processImport의 asyncJobService.updateProgress(jobId, ...)가 존재하지
    // 않는 잡을 갱신하려다 조용히 실패한다. T3 이전에는 importFile()에 트랜잭션이 없어 createJob()이
    // 즉시 커밋됐으므로 이 경합이 없었다 — 트랜잭션 경계를 추가하며 새로 생긴 회귀이므로 커밋 이후로
    // enqueue 를 미룬다.
    AfterCommitRunner.run(
        () ->
            jobScheduler.enqueue(
                () ->
                    processImport(
                        jobId,
                        datasetId,
                        filePath,
                        finalMappingsPath,
                        parseOptsPath,
                        safeFileName,
                        fileSize,
                        upperFileType,
                        userId,
                        username,
                        ipAddress,
                        userAgent,
                        importModeName,
                        tenantId)));

    return new ImportStartResponse(jobId, "PENDING");
  }

  @Job(name = "Data import: %5 → dataset %1")
  public void processImport(
      String jobId,
      Long datasetId,
      String filePath,
      String mappingsPath,
      String parseOptsPath,
      String fileName,
      Long fileSize,
      String fileType,
      Long userId,
      String username,
      String ipAddress,
      String userAgent,
      String importModeName,
      long tenantId) {
    // 잡 스레드에는 요청 컨텍스트가 없다. RLS가 걸린 dataset/data 테이블을 읽고 쓰려면 스코프가 필요하다.
    // 손으로 set → try → finally clear 하지 않고 runScoped 로 감싼다 — 본문이 어디서 던지든 진입 전
    // 상태로 되돌아가므로(진입 전이 null 이면 clear 와 동일), "컨텍스트가 새지 않게 하는 규칙"을 사람이
    // 기억하는 대신 구조가 보장한다(TenantContext#runScoped 참조).
    // 이 메서드에 @Transactional을 붙이면 안 된다 — 본문 시작 전에 트랜잭션이 열려 이미 늦는다.
    TenantContext.runScoped(
        tenantId,
        () ->
            processImportScoped(
                jobId,
                datasetId,
                filePath,
                mappingsPath,
                parseOptsPath,
                fileName,
                fileSize,
                fileType,
                userId,
                username,
                ipAddress,
                userAgent,
                importModeName));
  }

  /**
   * 임포트 본문 — 항상 테넌트 스코프 <b>안에서</b> 호출된다({@link #processImport} 가 유일한 호출자).
   *
   * <p>스코프 수립/해제를 본문에서 분리한 이유: 본문이 500줄에 걸쳐 여러 트랜잭션과 재시도 억제 로직을 다루는데, 그 안에 컨텍스트 정리 책임까지 섞이면 "어느 문장이
   * try 안이어야 하는가" 를 사람이 계속 따져야 한다. 스코프는 호출부의 {@code runScoped} 가 구조로 보장한다.
   */
  private void processImportScoped(
      String jobId,
      Long datasetId,
      String filePath,
      String mappingsPath,
      String parseOptsPath,
      String fileName,
      Long fileSize,
      String fileType,
      Long userId,
      String username,
      String ipAddress,
      String userAgent,
      String importModeName) {
    // UPSERT/REPLACE(PK 有)가 사용하는 staging 테이블명. finally에서 성공/실패 무관하게 항상 정리한다.
    String stagingTable = null;
    // 알림 문구용 데이터셋 이름. 조회 자체가 실패해도 알림은 나가야 하므로 id 로 초기화한다.
    String datasetNameForNotification = String.valueOf(datasetId);

    try {
      datasetNameForNotification =
          datasetRepository
              .findById(datasetId)
              .map(d -> d.name())
              .orElse(String.valueOf(datasetId));
      asyncJobService.updateProgress(
          jobId, "PARSING", 10, "Parsing file...", Map.of("totalRows", 0, "processedRows", 0));

      // Load parse options
      // 옵션 파일을 읽지 못하면 기본값으로 이어 가지 않고 잡을 실패시킨다(WD-253) — 기본값으로 읽으면 사용자가 고른 시트·인코딩·구분자
      // 대신 다른 데이터가 조용히 적재된다. 아래 catch 경로가 실패 처리·알림·감사 로그를 남긴다. 경로가 비었으면(옵션 없이 시작) 기본값이 맞다.
      ParseOptions parseOptions = ParseOptions.defaults();
      if (parseOptsPath != null && !parseOptsPath.isEmpty()) {
        try {
          String optsJson = Files.readString(Path.of(parseOptsPath));
          parseOptions = objectMapper.readValue(optsJson, ParseOptions.class);
        } catch (Exception e) {
          throw new ImportProcessingException(PARSE_OPTIONS_UNREADABLE, e);
        }
      }

      Path path = Path.of(filePath);
      String fileTypeLower = fileType.toLowerCase(Locale.ROOT);
      // 람다(writeToTarget 등)에서 캡처하려면 effectively-final이어야 하므로 확정 값을 복사한다.
      final ParseOptions parseOptionsFinal = parseOptions;

      // Task2: 검증(Pass1)이 전량 스트리밍하며 행수를 세므로, 별도의 countRows() pre-scan은 더 이상 필요 없다
      // (기존에는 진행률 분모를 위해 파일을 한 번 더 스캔했으나, Pass1이 그 역할을 겸한다).
      asyncJobService.updateProgress(
          jobId,
          "VALIDATING",
          20,
          "Validating data...",
          Map.of("totalRows", 0, "processedRows", 0));

      // Load dataset columns / mappings / mode
      List<DatasetColumnResponse> columns = columnRepository.findByDatasetId(datasetId);
      List<ColumnMappingEntry> mappings = null;
      if (mappingsPath != null && !mappingsPath.isEmpty()) {
        String mappingsJson = Files.readString(Path.of(mappingsPath));
        mappings =
            objectMapper.readValue(mappingsJson, new TypeReference<List<ColumnMappingEntry>>() {});
      }
      // 새 잡은 importFile 이 이미 거른 매핑만 저장하므로 여기 걸리는 것은 WD-608 이전에 큐에 들어간 잡이나 손으로 고친 임시 매핑 파일뿐이다 —
      // 그래도 NPE 범용 문구로 끝나지 않게 같은 규칙으로 확인하고, 아래 catch 가 한국어 문구를 실패 사유로 남기도록
      // ImportProcessingException 으로
      // 감싼다.
      try {
        ColumnMappingEntry.requireComplete(mappings);
      } catch (IllegalArgumentException e) {
        throw new ImportProcessingException(e.getMessage(), e);
      }
      boolean hasMappings = mappings != null && !mappings.isEmpty();
      List<ColumnMappingEntry> mappingsFinal = mappings;

      ImportMode importMode =
          ImportMode.valueOf(
              importModeName != null && !importModeName.isEmpty()
                  ? importModeName
                  : ImportMode.APPEND.name());

      // 검증 단계 중(또는 잡이 집히기 전)에 데이터셋이 지워졌으면 적재 단계(writeToTarget)와 같은 「삭제되어…」 안내로 끝낸다(WD-677).
      // 예전에는 인자 없는 orElseThrow() 의 NoSuchElementException 이 범용 「관리자에게 문의」 문구로 떨어져 원인을 알 수 없었다.
      DatasetResponse dataset =
          datasetRepository
              .findById(datasetId)
              .orElseThrow(
                  () ->
                      new ImportProcessingException(
                          DATASET_GONE_MESSAGE, new DatasetNotFoundException()));

      // 데이터를 건드리기 전에 헤더와 매핑을 확인한다(WD-369 빈 이름 열, WD-1941 맞는 열 없음). 던지면 아래 catch 가
      // InvalidFileHeaderException 의 한국어 메시지를 실패 사유로 남긴다. 데이터셋 존재 확인 뒤에 두는 까닭: 지워진 데이터셋은 컬럼이
      // 비어 있어 「맞는 열 없음」으로 잘못 안내된다(WD-677).
      requireImportableColumns(path, fileTypeLower, parseOptionsFinal, mappings, columns);
      List<String> columnNames = columns.stream().map(DatasetColumnResponse::columnName).toList();
      // 대상 테이블에 바로 넣는 경로(APPEND·PK 없는 REPLACE)는 컬럼 타입을 넘겨야 GEOMETRY 가
      // ST_GeomFromGeoJSON(?) 로 들어간다 — 없으면 GeoJSON 문자열이 varchar 로 묶여 PG 가 거부한다(WD-160).
      // staging 경로는 staging 테이블을 introspect 해 같은 placeholder 를 이미 쓴다.
      Map<String, String> columnTypes = new HashMap<>();
      for (DatasetColumnResponse col : columns) {
        columnTypes.put(col.columnName(), col.dataType());
      }
      List<String> pkColumns =
          columns.stream()
              .filter(DatasetColumnResponse::isPrimaryKey)
              .map(DatasetColumnResponse::columnName)
              .toList();

      // UPSERT/REPLACE(PK 有)는 staging 테이블에 순서대로(배치 커밋) 적재한 뒤, promote 시점에
      // SQL의 DISTINCT ON (pk) ORDER BY pk, _seq DESC로 파일 내 중복 PK를 last-write-wins로 접는다
      // (#281과 동일 목적). 배치 경계를 넘나드는 dedup을 JVM 힙(LinkedHashMap) 대신 DB 엔진에 위임해
      // 대용량 파일에서도 전체 행을 메모리에 들고 있지 않는다. REPLACE(PK 無)는 unique index가 없어
      // dedup 자체가 불필요하므로 staging 없이 target에 직접 적재한다.
      boolean useStaging =
          importMode == ImportMode.UPSERT
              || (importMode == ImportMode.REPLACE && !pkColumns.isEmpty());

      // ---- 배치 콜백에서 캡처할 누적 상태 (1-요소 배열/가변 리스트로 effectively-final 우회) ----
      int[] processedSoFar = {0}; // 검증까지 완료한 행 수(유효+오류) — rowIndexBase 및 최종 totalRows로 사용
      int[] validCount = {0};
      int[] errorCount = {0};
      int[] outerProcessed = {0}; // 실제 INSERT/staging에 반영된 행 수 누적 — progress 40~100% 분자
      List<ValidationErrorDetail> detailErrorsAccum = new ArrayList<>();
      List<String> simpleErrorsAccum = new ArrayList<>();
      boolean[] anyValueFound = {false}; // 데이터셋 컬럼에 들어갈 비어 있지 않은 값이 하나라도 나왔는가(WD-1941)
      boolean[] pkNullFound = {false};
      List<ValidationErrorDetail> pkErrorsAccum = new ArrayList<>();
      boolean[] replaceNoPkTruncated = {false}; // REPLACE(PK 無) lazy truncate: 유효 행 발견 시 1회만
      // 열마다 일·월 순서(일/월/연도 vs 월/일/연도)를 파일 전체 기준으로 하나로 정하는 상태(WD-246). Pass1 이 전량을 훑으며
      // 근거 값으로 순서를 정하고 섞인 열을 거부한 뒤, Pass2 가 같은 상태로 모든 행을 해석한다 — 파일을 더 읽지 않는다.
      DataValidationService.DateOrderContext dateOrders =
          new DataValidationService.DateOrderContext();

      // Pass1 콜백: 검증 전용. 삽입하지 않고 카운트/오류만 누적하며, 첫 오류가 나오는 배치에서 fail-fast로
      // 중단한다(부분 적재 방지). rowIndexBase는 이전까지 누적 처리된 행 수(전역 오프셋)로, 오류 rowNumber가
      // 배치 로컬이 아닌 파일 전역 기준이 되게 한다(validateImport와 동일 패턴).
      Consumer<List<Map<String, String>>> validateBatch =
          batch -> {
            if (hasMappings) {
              DataValidationService.ValidationResultWithDetails vr =
                  validationService.validateWithMapping(
                      batch, columns, mappingsFinal, processedSoFar[0], dateOrders);
              validCount[0] += vr.validCount();
              errorCount[0] += vr.errorCount();
              anyValueFound[0] = anyValueFound[0] || hasAnyValue(vr.validRows());
              if (detailErrorsAccum.size() < 100) {
                int remaining = 100 - detailErrorsAccum.size();
                detailErrorsAccum.addAll(vr.errors().stream().limit(remaining).toList());
              }
            } else {
              DataValidationService.ValidationResult vr =
                  validationService.validate(batch, columns, processedSoFar[0], dateOrders);
              validCount[0] += vr.validCount();
              errorCount[0] += vr.errorCount();
              anyValueFound[0] = anyValueFound[0] || hasAnyValue(vr.validRows());
              if (simpleErrorsAccum.size() < 100) {
                int remaining = 100 - simpleErrorsAccum.size();
                simpleErrorsAccum.addAll(vr.errors().stream().limit(remaining).toList());
              }
            }
            processedSoFar[0] += batch.size();

            // fail-fast: 검증 오류가 하나라도 나오면 즉시 스트림을 중단한다(부분 적재 방지, Task2).
            // 예외를 던져 parseStreaming 루프를 빠져나오고, 바깥에서 잡아 검증 실패 판정으로 진입시킨다.
            if (errorCount[0] >= 1) {
              throw new ValidationAbortException();
            }

            // 검증 단계는 전체 행수(분모)를 아직 모르므로 % 대신 고정값(20)으로 두어 UI가
            // "검증 중…"을 스피너로 렌더하게 하고, processedRows만 실시간으로 갱신한다.
            asyncJobService.updateProgress(
                jobId,
                "VALIDATING",
                20,
                "Validating data...",
                Map.of("processedRows", processedSoFar[0]));
          };

      // Pass 1: 전량 검증. 첫 오류가 나오는 배치에서 ValidationAbortException으로 중단한다.
      // 파서가 건너뛴 빈 행 수(WD-255)는 전량을 읽은 Pass1 값을 결과에 쓴다 — Pass2 도 같은 행을 건너뛴다.
      boolean validationPassed;
      int skippedRowsFinal = 0;
      try {
        skippedRowsFinal =
            fileParserService.parseStreaming(
                path, fileTypeLower, parseOptionsFinal, BATCH_SIZE, validateBatch);
        validationPassed = errorCount[0] == 0;
      } catch (ValidationAbortException abort) {
        validationPassed = false;
        log.warn(
            "Validation aborted (fail-fast) for dataset {} at row ~{}: {} error(s)",
            datasetId,
            processedSoFar[0],
            errorCount[0]);
      }

      int totalRowsFinal = processedSoFar[0]; // Pass1이 전량 스트리밍하며 센 파일 전체 행수
      final int totalRowsForProgress = Math.max(totalRowsFinal, 1); // 0 나눗셈 방지
      int validCountFinal;
      int errorCountFinal = errorCount[0];

      if (!validationPassed) {
        // fail-fast: 검증 오류가 하나라도 있으면 전량 미적재. 첫 불량 행 상세를 메시지에 실어 원인 파악을 돕는다.
        // 한국어 UI와 문구를 맞춘다(#309). 행/컬럼/값/사유의 정보 구조는 그대로 유지해 사용자가 어디를 고칠지 알 수 있게 한다.
        String sampleError =
            hasMappings
                ? (detailErrorsAccum.isEmpty()
                    ? null
                    : detailErrorsAccum.get(0).rowNumber()
                        + "행 '"
                        + detailErrorsAccum.get(0).columnLabel()
                        + "' 컬럼 - "
                        + detailErrorsAccum.get(0).error())
                : (simpleErrorsAccum.isEmpty() ? null : simpleErrorsAccum.get(0));
        String failMessage =
            "검증 실패로 한 행도 적재되지 않았습니다 (오류 "
                + errorCountFinal
                + "건)"
                + (sampleError != null ? " — 예: " + sampleError : "");

        Object errorsForJson = hasMappings ? detailErrorsAccum : simpleErrorsAccum;
        String errorJson = objectMapper.writeValueAsString(Map.of("errors", errorsForJson));

        Map<String, Object> metadata =
            Map.of(
                "fileName",
                fileName,
                "fileSize",
                fileSize,
                "fileType",
                fileType,
                "totalRows",
                totalRowsFinal,
                "successRows",
                0,
                "errorRows",
                errorCountFinal,
                "errorDetails",
                errorJson);

        auditLogService.log(
            userId,
            username,
            "IMPORT",
            "dataset",
            String.valueOf(datasetId),
            IMPORT_AUDIT_PREFIX + fileName,
            ipAddress,
            userAgent,
            "FAILURE",
            failMessage,
            metadata);

        log.error(
            "Import failed: validation error(s) found for dataset {} — {}", datasetId, failMessage);
        // 감사 로그 뒤·return 직전 — 순서 규칙은 failImport 참조
        failImport(jobId, failMessage, userId, datasetId, datasetNameForNotification);
        return;
      }

      // 열 이름은 맞아도 그 열의 값이 모든 행에서 비어 있으면 넣을 것이 없다 — 그대로 두면 REPLACE 가 기존 행을 지우고 빈 행만 남긴다(WD-1941).
      // 헤더만으로는 알 수 없어 전량을 읽은 Pass1 뒤에 본다. 데이터를 건드리기 전이고, 던지면 아래 catch 가 문구를 실패 사유로 남긴다.
      if (totalRowsFinal > 0 && !anyValueFound[0]) {
        throw new ImportProcessingException(NO_IMPORTABLE_VALUE);
      }

      // ---- Pass 2: 삽입. 여기 도달했다는 것은 파일 전체가 검증을 통과했다는 뜻이다(validationPassed==true). ----
      validCountFinal = validCount[0];

      // 스테이징 생성은 삽입 경로에서만 수행한다 — 검증 중단(fail-fast) 시엔 빈 스테이징을 만들지 않는다
      // (Task2 핵심 위험 1: 스테이징 생명주기). finally의 dropStagingTable은 stagingTable==null이면 no-op.
      if (useStaging) {
        stagingTable = dataTableRowService.createStagingTable(dataset.tableName(), columnNames);
      }
      final String stagingTableFinal = stagingTable;

      // Pass 2 콜백: 삽입 전용. 이미 전량 검증을 통과했으므로 배치 전 행을 그대로 적재한다. 검증기와 동일한
      // toRows() 변환을 사용해 "검증 통과 == 값 변환 성공"이 두 패스에서 어긋나지 않게 한다(핵심 위험 3).
      Consumer<List<Map<String, String>>> insertBatch =
          batch -> {
            List<List<Object>> rows =
                validationService.toRows(batch, columns, mappingsFinal, dateOrders);
            List<Map<String, Object>> rowMapsBatch =
                rows.stream()
                    .map(
                        row -> {
                          Map<String, Object> rowMap = new HashMap<>();
                          for (int i = 0; i < columnNames.size() && i < row.size(); i++) {
                            rowMap.put(columnNames.get(i), row.get(i));
                          }
                          return rowMap;
                        })
                    .toList();

            final int base = outerProcessed[0];

            switch (importMode) {
              case APPEND -> {
                // 검증(Pass1)이 삽입(Pass2) 전에 전량 완료되므로 "검증 실패로 인한" 부분 적재는 없다.
                // 삽입 도중 DB 오류(기본 키 충돌 등)로 인한 부분 적재는, 아래에서 삽입 스트림 전체를 하나의
                // 트랜잭션으로 감싸 막는다(WD-386). 배치는 여전히 BATCH_SIZE 단위로 스트리밍해 넣으므로
                // 대용량 파일을 메모리에 올리지 않는다 — 커밋만 마지막에 한 번 한다.
                BiConsumer<Integer, Integer> wrapped =
                    (processed, total) -> {
                      int globalProcessed = base + processed;
                      int pct = 40 + (int) ((globalProcessed / (double) totalRowsForProgress) * 60);
                      // 긴 삽입 트랜잭션에 합류하지 않도록 진행률은 독립 커밋한다(WD-386).
                      asyncJobService.updateProgressInNewTransaction(
                          jobId,
                          "INSERTING",
                          Math.min(pct, 100),
                          "Inserting data...",
                          Map.of("totalRows", totalRowsFinal, "processedRows", globalProcessed));
                    };
                dataWrite(
                    () ->
                        dataTableRowService.insertBatchWithProgress(
                            dataset.tableName(), columnNames, rowMapsBatch, wrapped, columnTypes));
                outerProcessed[0] = base + rowMapsBatch.size();
              }
              case UPSERT -> {
                if (pkNullFound[0]) {
                  return; // 이미 NULL PK 확정 — 남은 배치는 staging 적재를 건너뛴다(promote 안 함)
                }
                // Use rowMaps which already have dataset column names as keys
                List<Map<String, String>> rowMapsAsStrings =
                    rowMapsBatch.stream()
                        .map(
                            row -> {
                              Map<String, String> strRow = new HashMap<>();
                              for (var entry : row.entrySet()) {
                                strRow.put(
                                    entry.getKey(),
                                    entry.getValue() != null ? entry.getValue().toString() : null);
                              }
                              return strRow;
                            })
                        .toList();
                DataValidationService.PkValidationResult pkValidation =
                    validationService.validatePrimaryKeys(rowMapsAsStrings, pkColumns, columns);
                if (!pkValidation.errors().isEmpty()) {
                  pkNullFound[0] = true;
                  if (pkErrorsAccum.size() < 100) {
                    int remaining = 100 - pkErrorsAccum.size();
                    pkErrorsAccum.addAll(pkValidation.errors().stream().limit(remaining).toList());
                  }
                  return;
                }
                BiConsumer<Integer, Integer> wrapped =
                    (processed, total) -> {
                      int globalProcessed = base + processed;
                      int pct = 40 + (int) ((globalProcessed / (double) totalRowsForProgress) * 60);
                      asyncJobService.updateProgress(
                          jobId,
                          "INSERTING",
                          Math.min(pct, 100),
                          "Upserting data...",
                          Map.of("totalRows", totalRowsFinal, "processedRows", globalProcessed));
                    };
                dataWrite(
                    () ->
                        dataTableRowService.insertStagingBatchWithProgress(
                            stagingTableFinal, columnNames, rowMapsBatch, wrapped));
                outerProcessed[0] = base + rowMapsBatch.size();
              }
              case REPLACE -> {
                BiConsumer<Integer, Integer> wrapped =
                    (processed, total) -> {
                      int globalProcessed = base + processed;
                      int pct = 40 + (int) ((globalProcessed / (double) totalRowsForProgress) * 60);
                      // PK 無 경로는 긴 삽입 트랜잭션 안이라 진행률을 독립 커밋한다(WD-386). PK 有 경로는 트랜잭션
                      // 밖이라 새 트랜잭션을 열어도 결과가 같다.
                      asyncJobService.updateProgressInNewTransaction(
                          jobId,
                          "INSERTING",
                          Math.min(pct, 100),
                          "Replacing table...",
                          Map.of("totalRows", totalRowsFinal, "processedRows", globalProcessed));
                    };
                if (!pkColumns.isEmpty()) {
                  dataWrite(
                      () ->
                          dataTableRowService.insertStagingBatchWithProgress(
                              stagingTableFinal, columnNames, rowMapsBatch, wrapped));
                } else {
                  // PK가 없으면 unique index가 없어 dedup이 불필요 — target에 직접 적재.
                  // lazy truncate: 유효 행이 처음 나올 때 1회만 truncate. 여기 도달했다는 것 자체가
                  // 전량 검증을 통과했다는 뜻이므로(fail-fast), 기존의 "전량 무효 시 보존" lazy 방어는
                  // 이제 도달하지 않지만 안전하게 유지한다.
                  if (!replaceNoPkTruncated[0]) {
                    dataTableRowService.truncateTable(dataset.tableName());
                    replaceNoPkTruncated[0] = true;
                  }
                  dataWrite(
                      () ->
                          dataTableRowService.insertBatchWithProgress(
                              dataset.tableName(),
                              columnNames,
                              rowMapsBatch,
                              wrapped,
                              columnTypes));
                }
                outerProcessed[0] = base + rowMapsBatch.size();
              }
            }
          };

      // 대상 테이블에 바로 넣는 모드는 삽입 스트림 전체를 하나의 트랜잭션으로 감싸 전부-아니면-전무로 만든다.
      // - REPLACE(PK 無): truncate + insert 가 원자적이어야 한다(중간 실패 시 기존 데이터 보존).
      // - APPEND(WD-386): 배치마다 커밋하면 뒤쪽 배치에서 기본 키가 충돌(파일 안 중복·기존 행과 충돌)할 때 앞 배치만
      //   남는 부분 적재가 생긴다. 한 트랜잭션이면 어떤 배치에서 실패해도 전부 롤백되어 대상 행 수가 그대로다.
      //   staging 을 거치지 않는 이유: staging DDL 이 원본 타입을 온전히 옮기지 못해(알 수 없는 타입→TEXT 등)
      //   INSERT … SELECT 가 실패할 수 있고, 모든 행을 두 번 쓰게 되기 때문이다.
      // UPSERT·REPLACE(PK 有)는 staging(별도 영구 테이블)에 배치 커밋하며 스트리밍하고 target 반영은 promote 에서
      // 원자적으로 하므로 스트림 전체 트랜잭션이 필요 없다.
      if (importMode == ImportMode.APPEND
          || (importMode == ImportMode.REPLACE && pkColumns.isEmpty())) {
        // WD-666: 대상 테이블에 쓰기 전, 같은 트랜잭션에서 데이터셋 행을 잡는다 — 삽입 스트림이 커밋될 때까지 truncate·NOT NULL
        // 필드 추가·삭제가 이 뒤로 줄 선다(정보 수정은 막지 않는다). REPLACE(PK 無)의 첫 배치 truncate 도 KEY SHARE 로 충분하다 —
        // 대상에 닿는 첫 문장이 TRUNCATE 라 격상 교착이 없다(WD-674, DatasetDataWriteLock 문서).
        writeToTarget(
            datasetId,
            userId,
            () -> {
              try {
                fileParserService.parseStreaming(
                    path, fileTypeLower, parseOptionsFinal, BATCH_SIZE, insertBatch);
              } catch (Exception e) {
                throw (e instanceof RuntimeException re) ? re : new RuntimeException(e);
              }
              return null;
            });
      } else {
        fileParserService.parseStreaming(
            path, fileTypeLower, parseOptionsFinal, BATCH_SIZE, insertBatch);
      }

      // UPSERT에서 NULL PK가 발견되면 promote 없이 실패 처리(기존과 동일 메시지/감사 로그).
      if (importMode == ImportMode.UPSERT && pkNullFound[0]) {
        String pkErrorJson = objectMapper.writeValueAsString(Map.of("errors", pkErrorsAccum));
        auditLogService.log(
            userId,
            username,
            "IMPORT",
            "dataset",
            String.valueOf(datasetId),
            IMPORT_AUDIT_PREFIX + fileName,
            ipAddress,
            userAgent,
            "FAILURE",
            "Primary key columns contain NULL values",
            Map.of(
                "fileName",
                fileName,
                "fileSize",
                fileSize,
                "fileType",
                fileType,
                "importMode",
                importModeName,
                "errorDetails",
                pkErrorJson));
        // 감사 로그 뒤·return 직전 — 순서 규칙은 failImport 참조
        failImport(
            jobId,
            "Primary key validation failed: NULL values in PK columns",
            userId,
            datasetId,
            datasetNameForNotification);
        return;
      }

      // 스트림 중 staging에 적재된 내용을 target으로 promote (UPSERT / REPLACE with PK)
      // promote 는 키마다 파일의 마지막 행만 남긴다(의도된 last-write-wins). 버려진 앞 행 수와 업서트의 추가·갱신 수를 결과·이력에
      // 함께 남겨, 「성공 N행」(파일 유효 행 수)과 실제 반영 행 수가 왜 다른지 알 수 있게 한다(WD-387). PK 경로가 아니면 null.
      Integer insertedRows = null;
      Integer updatedRows = null;
      Integer duplicateKeyRows = null;
      if (validCountFinal > 0) {
        if (importMode == ImportMode.UPSERT) {
          log.info("UPSERT mode: promoting staging to target on PK columns {}", pkColumns);
          // WD-666: promote 는 대상 테이블 쓰기다 — 예전에는 트랜잭션 없이 나갔다. 잠금과 같은 트랜잭션으로 묶어 구조 변경·삭제와 줄 세운다.
          DataTableRowService.UpsertResult upsertResult =
              writeToTarget(
                  datasetId,
                  userId,
                  () ->
                      dataWrite(
                          () ->
                              dataTableRowService.promoteStagingToUpsert(
                                  stagingTableFinal,
                                  dataset.tableName(),
                                  columnNames,
                                  pkColumns,
                                  null)));
          log.info(
              "UPSERT mode: promoted — inserted={}, updated={}",
              upsertResult.inserted(),
              upsertResult.updated());
          insertedRows = upsertResult.inserted();
          updatedRows = upsertResult.updated();
          duplicateKeyRows =
              Math.max(0, validCountFinal - upsertResult.inserted() - upsertResult.updated());
        } else if (importMode == ImportMode.REPLACE && !pkColumns.isEmpty()) {
          log.info("REPLACE mode: promoting staging to target (truncate + insert) atomically");
          // 교체는 대상을 비운 뒤 넣으므로, 같은 트랜잭션에서 센 대상 행 수가 곧 반영된 행 수다
          // WD-666: 교체 promote 도 같은 트랜잭션의 첫 문장으로 데이터셋 행을 잡는다. 데이터 탭 truncate 와 달리 FOR UPDATE 가 아니라
          // 데이터 쓰기 잠금(KEY SHARE)이다 — 대상에 닿는 첫 문장이 TRUNCATE 라 격상 교착이 없다(WD-674, DatasetDataWriteLock
          // 문서).
          long replacedRows =
              writeToTarget(
                  datasetId,
                  userId,
                  () ->
                      dataWrite(
                          () -> {
                            dataTableRowService.promoteStagingToReplace(
                                stagingTableFinal, dataset.tableName(), columnNames, pkColumns);
                            return dataTableRowService.countRows(dataset.tableName());
                          }));
          duplicateKeyRows = (int) Math.max(0, validCountFinal - replacedRows);
        }
      }

      // Log success to audit_log
      String errorJson = null;
      List<?> errorsForJson = hasMappings ? detailErrorsAccum : simpleErrorsAccum;
      if (!errorsForJson.isEmpty()) {
        errorJson = objectMapper.writeValueAsString(Map.of("errors", errorsForJson));
      }

      Map<String, Object> metadata = new HashMap<>();
      metadata.put("fileName", fileName);
      metadata.put("fileSize", fileSize);
      metadata.put("fileType", fileType);
      metadata.put("importMode", importMode.name());
      metadata.put("totalRows", totalRowsFinal);
      metadata.put("successRows", validCountFinal);
      metadata.put("errorRows", errorCountFinal);
      metadata.put("skippedRows", skippedRowsFinal); // WD-255: 건너뛴 빈 행 수
      putPkPromoteCounts(metadata, insertedRows, updatedRows, duplicateKeyRows); // WD-387
      if (errorJson != null) {
        metadata.put("errorDetails", errorJson);
      }

      Map<String, Object> jobResult = new HashMap<>();
      jobResult.put("totalRows", totalRowsFinal);
      jobResult.put("successRows", validCountFinal);
      jobResult.put("errorRows", errorCountFinal);
      jobResult.put("skippedRows", skippedRowsFinal);
      putPkPromoteCounts(jobResult, insertedRows, updatedRows, duplicateKeyRows); // WD-387
      asyncJobService.completeJob(jobId, jobResult);

      notificationService.notifyImportCompleted(
          userId, datasetId, datasetNameForNotification, true);

      auditLogService.log(
          userId,
          username,
          "IMPORT",
          "dataset",
          String.valueOf(datasetId),
          IMPORT_AUDIT_PREFIX + fileName,
          ipAddress,
          userAgent,
          "SUCCESS",
          null,
          metadata);

      log.info(
          "Import completed for dataset {}. Valid: {}, Errors: {}",
          datasetId,
          validCountFinal,
          errorCountFinal);

    } catch (Exception e) {
      log.error("Import failed for dataset {}", datasetId, e);

      String userMessage = toUserFriendlyMessage(e);
      // 예외 경로는 기존대로 감사 로그보다 먼저 실패 처리·알림을 한다(감사 로그가 던져도 알림은 이미 1번 나감).
      failImport(jobId, userMessage, userId, datasetId, datasetNameForNotification);

      Map<String, Object> metadata =
          Map.of(
              "fileName",
              fileName,
              "fileSize",
              fileSize,
              "fileType",
              fileType,
              "error",
              userMessage);

      auditLogService.log(
          userId,
          username,
          "IMPORT",
          "dataset",
          String.valueOf(datasetId),
          IMPORT_AUDIT_PREFIX + fileName,
          ipAddress,
          userAgent,
          "FAILURE",
          userMessage,
          metadata);

      // Jobrunr 재시도를 막기 위해 예외를 재투척하지 않고 여기서 종료.
      // 재투척 시 Jobrunr이 자동 재시도하여 이미 삭제된 임시 파일에 접근하거나
      // 감사 로그가 중복 기록되는 문제(#168)가 발생한다.
    } finally {
      // Clean up temp files + staging table (성공/실패 무관하게 항상 정리)
      try {
        Files.deleteIfExists(Path.of(filePath));
        if (mappingsPath != null && !mappingsPath.isEmpty()) {
          Files.deleteIfExists(Path.of(mappingsPath));
        }
        if (parseOptsPath != null && !parseOptsPath.isEmpty()) {
          Files.deleteIfExists(Path.of(parseOptsPath));
        }
        if (stagingTable != null) {
          dataTableRowService.dropStagingTable(stagingTable);
        }
      } catch (Exception e) {
        log.warn("Failed to delete temp file: {}", filePath, e);
      }
      // 여기서 TenantContext 를 지우지 않는다 — 스코프 해제는 호출부의 runScoped 가 담당한다.
      // 이 정리(임시 파일·staging DROP)는 RLS 대상 테이블을 건드리므로 스코프 안이어야 한다.
    }
  }

  /**
   * 임포트 잡을 실패(FAILED)로 끝내고 요청자에게 「임포트 실패」 알림(토스트·알림함)을 보낸다. 임포트가 실패로 끝나는 모든 지점은 이 메서드 하나를 거친다 — 잡
   * 상태와 알림을 따로 부르던 시절, WD-96 fail-fast 전환으로 생긴 return 경로(검증 실패·기본 키 빈 값)에서 알림만 빠졌던 결함(WD-102)이 실패
   * 지점이 늘어날 때 되풀이되지 않게 한다.
   *
   * <p>호출 순서 규칙(같은 실패에 알림이 정확히 한 번 가도록):
   *
   * <ul>
   *   <li>return 으로 끝나는 실패 경로는 감사 로그까지 남긴 <b>뒤</b>, return 직전에 부른다. 그 앞의 직렬화·감사 로그 저장이 던지면 catch 가
   *       이 메서드를 대신 한 번 부르므로, 여기를 먼저 부르면 알림이 두 번 간다.
   *   <li>catch 경로는 감사 로그 <b>앞</b>에서 부른다(기존 동작). 감사 로그가 던져도 실패 처리·알림은 이미 끝나 있다.
   * </ul>
   *
   * @param failMessage 잡에 남길 실패 사유(진행 화면에 그대로 보인다)
   * @param datasetName 알림 문구에 넣을 데이터셋 이름
   */
  private void failImport(
      String jobId, String failMessage, Long userId, Long datasetId, String datasetName) {
    asyncJobService.failJob(jobId, failMessage);
    notificationService.notifyImportCompleted(userId, datasetId, datasetName, false);
  }

  /** 데이터셋 가져오기 이력 한 페이지(최신 순, SQL 페이징 — WD-535). page·size 범위 검증은 컨트롤러가 한다. */
  public PageResponse<ImportResponse> getImportsByDatasetId(Long datasetId, int page, int size) {
    datasetRepository
        .findById(datasetId)
        .orElseThrow(() -> new IllegalArgumentException(DatasetNotFoundException.MESSAGE));

    PageResponse<AuditLogResponse> auditLogs =
        auditLogService.findByResource("IMPORT", "dataset", String.valueOf(datasetId), page, size);
    return auditLogs.map(this::mapToImportResponse);
  }

  public ImportResponse getImportById(Long datasetId, Long importId) {
    datasetRepository
        .findById(datasetId)
        .orElseThrow(() -> new IllegalArgumentException(DatasetNotFoundException.MESSAGE));

    // 없는 id·다른 데이터셋의 가져오기·가져오기가 아닌 감사 기록(같은 데이터셋의 내보내기 등)은 모두 같은 404 로 답한다(WD-250) —
    // 감사 기록 id 는 모든 행위가 공유하는 번호라, 행위 종류를 보지 않으면 내보내기 기록이 가져오기 이력처럼 보였다.
    AuditLogResponse auditLog =
        auditLogService.findById(importId).orElseThrow(ImportNotFoundException::new);

    if (!"IMPORT".equals(auditLog.actionType())
        || !"dataset".equals(auditLog.resource())
        || !String.valueOf(datasetId).equals(auditLog.resourceId())) {
      throw new ImportNotFoundException();
    }

    return mapToImportResponse(auditLog);
  }

  private ImportResponse mapToImportResponse(AuditLogResponse auditLog) {
    Map<String, Object> meta = parseMetadata(auditLog.metadata());

    String status =
        switch (auditLog.result()) {
          case "SUCCESS" -> "COMPLETED";
          case "FAILURE" -> "FAILED";
          default -> auditLog.result();
        };

    Long datasetId = null;
    if (auditLog.resourceId() != null) {
      try {
        datasetId = Long.parseLong(auditLog.resourceId());
      } catch (NumberFormatException ignored) {
        // Value is not a valid number; skip numeric detection
      }
    }

    return new ImportResponse(
        auditLog.id(),
        datasetId,
        getMetaString(meta, "fileName"),
        getMetaLong(meta, "fileSize"),
        getMetaString(meta, "fileType"),
        status,
        getMetaInteger(meta, "totalRows"),
        getMetaInteger(meta, "successRows"),
        getMetaInteger(meta, "errorRows"),
        getMetaInteger(meta, "duplicateKeyRows"),
        meta.get("errorDetails"),
        auditLog.errorMessage(),
        auditLog.username(),
        null,
        auditLog.actionTime(),
        auditLog.actionTime());
  }

  /**
   * 업서트·교체(PK) 반영 결과를 결과 맵에 넣는다(WD-387). 값이 없는 항목(PK 경로가 아니거나 교체의 추가·갱신)은 넣지 않는다 — 화면은 키가 있을 때만 그
   * 줄을 보인다.
   */
  private static void putPkPromoteCounts(
      Map<String, Object> target,
      Integer insertedRows,
      Integer updatedRows,
      Integer duplicateKeyRows) {
    if (insertedRows != null) target.put("insertedRows", insertedRows);
    if (updatedRows != null) target.put("updatedRows", updatedRows);
    if (duplicateKeyRows != null) target.put("duplicateKeyRows", duplicateKeyRows);
  }

  /**
   * 감사 로그 메타데이터(JSON 문자열)를 맵으로 읽는다. 감사 리포지토리가 JSONB 를 문자열로 풀어 주므로({@code
   * AuditLogResponse.metadata}) 여기서는 jOOQ JSONB 를 다루지 않는다(WD-485). 읽지 못하면 빈 맵.
   */
  @SuppressWarnings("unchecked")
  private Map<String, Object> parseMetadata(String metadata) {
    if (metadata == null) {
      return Map.of();
    }
    try {
      return objectMapper.readValue(metadata, new TypeReference<Map<String, Object>>() {});
    } catch (Exception e) {
      log.warn("Failed to parse audit log metadata", e);
      return Map.of();
    }
  }

  private String getMetaString(Map<String, Object> meta, String key) {
    Object value = meta.get(key);
    return value != null ? value.toString() : null;
  }

  private Long getMetaLong(Map<String, Object> meta, String key) {
    Object value = meta.get(key);
    if (value instanceof Number n) return n.longValue();
    if (value != null) {
      try {
        return Long.parseLong(value.toString());
      } catch (NumberFormatException ignored) {
        // Value is not parseable as Long; try next type
      }
    }
    return null;
  }

  private Integer getMetaInteger(Map<String, Object> meta, String key) {
    Object value = meta.get(key);
    if (value instanceof Number n) return n.intValue();
    if (value != null) {
      try {
        return Integer.parseInt(value.toString());
      } catch (NumberFormatException ignored) {
        // Value is not parseable as Integer; fall through to return null
      }
    }
    return null;
  }

  private String getFileType(String filename) {
    int lastDot = filename.lastIndexOf('.');
    if (lastDot > 0 && lastDot < filename.length() - 1) {
      return filename.substring(lastDot + 1).toLowerCase(Locale.ROOT);
    }
    return "";
  }

  /** 파일에서 데이터셋으로 들어갈 열이 하나도 없을 때의 거절 문구(WD-1941). */
  static final String NO_IMPORTABLE_COLUMN =
      "가져올 열이 하나도 없습니다. 파일의 열 이름을 데이터셋의 컬럼 이름과 같게 고치거나, 열 매핑에서 파일의 열을 데이터셋 컬럼에 하나 이상 연결해 주세요.";

  /** 첫 줄을 열 이름으로 쓰지 않는 CSV 의 거절 문구(WD-1941) — 열 이름이 파일에 없으니 이름을 고치라는 대신 자동 이름으로 매핑하라고 안내한다. */
  static final String NO_IMPORTABLE_COLUMN_WITHOUT_HEADER =
      "가져올 열이 하나도 없습니다. 열 이름이 없는 파일의 열은 순서대로 column_1, column_2 …로 부릅니다. 열 매핑에서 이 이름을 데이터셋 컬럼에 하나 이상 연결해 주세요.";

  /** 연결된 열은 있지만 그 값이 모든 행에서 비어 있을 때의 임포트 실패 사유(WD-1941). */
  static final String NO_IMPORTABLE_VALUE =
      "가져올 값이 하나도 없습니다. 데이터셋 컬럼에 연결된 열의 값이 모든 행에서 비어 있어 기존 데이터를 그대로 두었습니다. 파일의 값이나 열 매핑을 확인해 주세요.";

  /**
   * 변환을 마친 행들에 저장할 값이 하나라도 있는지 본다(WD-1941). 문자 컬럼에는 따옴표 안의 공백(' ')이나 전각 공백·NBSP 가 그대로 남을 수 있어, 보이는
   * 글자가 없는 문자열은 null 과 같이 값이 없는 것으로 친다.
   */
  private static boolean hasAnyValue(List<List<Object>> convertedRows) {
    return convertedRows.stream()
        .flatMap(List::stream)
        .anyMatch(value -> value instanceof String text ? TextRules.hasText(text) : value != null);
  }

  /**
   * 임포트 파일의 헤더와 매핑이 데이터를 넣을 수 있는 조합인지 확인한다. 아니면 {@link InvalidFileHeaderException}(400)을 던진다 — 이름이
   * 같은 빈 열 여럿 중 하나를 매핑했거나(WD-369), 데이터셋 컬럼에 들어갈 열이 하나도 없는 경우(WD-1941). 빈 열 사유가 더 구체적이라 먼저 본다.
   *
   * <p>헤더가 빈 목록(빈 파일)이면 가져올 행이 없으므로 검사하지 않는다. 헤더는 여기서 한 번 더 읽는다 — 행은 첫 행에서 멈추지만, 엑셀은 통합 문서를 다시 열고
   * 공유 문자열 표를 모두 읽는다.
   */
  private void requireImportableColumns(
      Path file,
      String fileType,
      ParseOptions parseOptions,
      List<ColumnMappingEntry> mappings,
      List<DatasetColumnResponse> columns)
      throws Exception {
    List<String> headers = fileParserService.parseHeaders(file, fileType, parseOptions);
    if (headers.isEmpty()) return;
    FileHeaderValidator.requireMappableBlankColumns(headers, mappings);
    if (!validationService.fillsAnyColumn(headers, columns, mappings)) {
      // hasHeader=false 는 CSV 에만 적용된다(엑셀은 늘 첫 행이 헤더)
      boolean generatedNames = "csv".equals(fileType) && !parseOptions.hasHeader();
      throw new InvalidFileHeaderException(
          generatedNames ? NO_IMPORTABLE_COLUMN_WITHOUT_HEADER : NO_IMPORTABLE_COLUMN);
    }
  }

  /** 같은 데이터셋에 진행 중인 가져오기가 있을 때의 409 메시지 — 사전 확인과 createJob 제약 위반 두 곳이 같은 문구를 쓴다. */
  static final String CONCURRENT_IMPORT_MESSAGE = "이미 진행 중인 임포트가 있습니다. 완료된 뒤 다시 시도해 주세요.";

  /** 임포트 잡이 파싱 옵션 파일을 읽지 못했을 때의 실패 사유(WD-253). */
  static final String PARSE_OPTIONS_UNREADABLE =
      "가져오기 설정(구분자·인코딩·시트 등)을 읽지 못해 가져오기를 중단했습니다. 파일을 다시 올려 가져오기를 다시 시작해 주세요.";

  /** 중복 키 실패 안내. 파일 안 중복·기존 데이터와의 충돌 두 경우를 함께 설명한다(WD-386). */
  static final String DUPLICATE_KEY_MESSAGE =
      "중복 데이터가 존재합니다. 파일 안에 같은 키 값이 반복되었거나 기존 데이터와 키 값이 겹칩니다."
          + " '업서트(UPSERT)' 모드를 사용하면 기존 데이터를 업데이트할 수 있습니다.";

  /** 진행 중 임포트를 하나로 묶는 async_job partial unique index 이름(V13 마이그레이션). */
  private static final String ACTIVE_IMPORT_UNIQUE_INDEX = "idx_async_job_active_unique";

  /** PostgreSQL 고유 제약 위반 SQLState. */
  private static final String PG_UNIQUE_VIOLATION = "23505";

  /**
   * 데이터 행 쓰기(대상·staging 적재, promote)를 실행하고, 그 쓰기가 고유 제약 위반으로 실패하면 사용자 안내 문구를 실은 {@link
   * ImportProcessingException} 으로 바꿔 던진다(WD-386).
   *
   * <p>중복 키 번역을 이 지점에서만 하는 이유: 원인 체인 어디에든 있는 DuplicateKeyException 을 「데이터 중복」으로 보면, 임포트
   * 이력·async_job 같은 관리용 고유 인덱스 충돌까지 사용자 데이터 문제로 잘못 안내한다. 판정은 메시지 문구가 아니라 예외 타입(Tibero 저장소가 번역한
   * Spring DuplicateKeyException)과 SQLState(PostgreSQL 23505)로 한다 — 메시지에는 사용자 값이 실릴 수 있다.
   */
  static void dataWrite(Runnable write) {
    dataWrite(
        () -> {
          write.run();
          return null;
        });
  }

  /** 임포트 도중 대상 데이터셋이 지워졌을 때의 실패 문구(WD-666) — 원문 SQL 오류(「테이블 없음」) 대신 보인다. */
  static final String DATASET_GONE_MESSAGE = "임포트 중 데이터셋이 삭제되어 데이터를 적재하지 않았습니다.";

  /**
   * 대상 테이블 쓰기를 한 트랜잭션으로 실행한다 — 첫 문장으로 데이터셋 행 쓰기 잠금(KEY SHARE)을 잡는다(WD-666, 공용 층 {@link
   * DatasetDataWriteLock#writeToDataset}, WD-672). 그 사이 데이터셋이 지워졌으면 사라진 테이블에 쓰지 않고 이유가 담긴 실패로 끝낸다.
   */
  private <T> T writeToTarget(Long datasetId, Long userId, Supplier<T> body) {
    return writeLock.writeToDataset(
        datasetId,
        ON_DATASET_GONE,
        () -> {
          T result = body.get();
          // WD-1833: 쓰기 본문이 끝난 뒤(커밋 직전) 같은 트랜잭션에서 그래프 반영을 등록한다 — 긴 적재가 작업 행 잠금을 쥐지 않고, 롤백되면 작업도
          // 남지 않는다.
          tableGraphSync.request(datasetId, userId);
          return result;
        });
  }

  /**
   * 잠글 때 대상 데이터셋이 없을 때의 실패 변환(WD-674) — 「삭제되어…」 안내는 잠금을 잡을 때 데이터셋이 없을 때만 붙인다. 예전에는 쓰기 본문 전체를 감싸 잡아,
   * 본문 안에서 난 무관한 {@link DatasetNotFoundException} 까지 삭제로 오인해 안내했다.
   *
   * <p>서비스와 단위 테스트(DataImportWriteTargetTest)가 같은 변환을 잠금 층에 넘기도록 상수로 둔다(WD-675).
   */
  static final Function<DatasetNotFoundException, ImportProcessingException> ON_DATASET_GONE =
      gone -> new ImportProcessingException(DATASET_GONE_MESSAGE, gone);

  /** 값을 돌려주는 데이터 행 쓰기용 {@link #dataWrite(Runnable)}. */
  static <T> T dataWrite(Supplier<T> write) {
    try {
      return write.get();
    } catch (RuntimeException e) {
      if (findInChain(e, DataImportService::isUniqueViolation).isPresent()) {
        throw new ImportProcessingException(DUPLICATE_KEY_MESSAGE, e);
      }
      throw e;
    }
  }

  /** 고유 제약 위반 예외인지 — Spring DuplicateKeyException 또는 SQLState 23505 인 SQLException. */
  private static boolean isUniqueViolation(Throwable t) {
    return t instanceof DuplicateKeyException
        || (t instanceof SQLException sql && PG_UNIQUE_VIOLATION.equals(sql.getSQLState()));
  }

  /**
   * 진행 중 임포트 고유 인덱스 충돌인지 — DB 서버 오류의 제약 이름만 본다(메시지 문구는 보지 않는다). 원인 체인(getCause)만 걷는다 — 연쇄
   * 예외(getNextException)까지 넓히지 않는다.
   */
  private boolean isActiveImportConflict(Throwable e) {
    return platformDbErrors.violatesConstraintOnCauseChain(e, ACTIVE_IMPORT_UNIQUE_INDEX);
  }

  /**
   * 원인 체인을 따라가며 조건에 맞는 첫 예외를 찾는다. 이미 본 예외로 돌아오면(자기 자신을 원인으로 둔 예외·순환 체인) 멈춘다 — 체인을 훑는 모든 판정이 이 한 곳의
   * 종료 규칙을 쓴다.
   */
  static Optional<Throwable> findInChain(Throwable e, Predicate<Throwable> match) {
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (Throwable t = e; t != null && seen.add(t); t = t.getCause()) {
      if (match.test(t)) {
        return Optional.of(t);
      }
    }
    return Optional.empty();
  }

  String toUserFriendlyMessage(Exception e) {
    // 잡이 스스로 실패 사유를 정한 경우(옵션 파일을 읽지 못함·데이터 행 중복 키 등, WD-253·WD-386)는 그 한국어 문구를 그대로 쓴다.
    if (e instanceof ImportProcessingException processing) {
      return processing.getMessage();
    }
    // 진행 중 임포트 고유 인덱스 충돌 — 제약 이름으로만 판정한다(메시지에는 사용자 데이터가 실릴 수 있다).
    if (isActiveImportConflict(e)) {
      return "이미 진행 중인 임포트가 있습니다. 완료 후 다시 시도해주세요.";
    }
    // 파서가 파일을 읽지 못한 경우(엑셀 아님·손상·암호·깨진 CSV)는 파서가 이미 사용자용 한국어 문구를 실어 두었다 — 그대로 쓴다(WD-204).
    // REPLACE·APPEND 경로는 트랜잭션 람다가 예외를 감쌀 수 있어 원인 체인까지 본다.
    Optional<Throwable> unreadable = findInChain(e, t -> t instanceof FileUnreadableException);
    if (unreadable.isPresent()) {
      return unreadable.get().getMessage();
    }
    // 헤더 규칙 위반(같은 이름 열 중복, WD-205)은 파서가 만든 한국어 문구를 그대로 쓴다. 메시지에 열 이름이 들어가므로
    // 아래 문자열 매칭("Connection" 등)보다 먼저 판정해야 열 이름 때문에 엉뚱한 문구로 바뀌지 않는다. 래핑돼 올 수 있어 원인 체인을 훑는다.
    Optional<Throwable> headerError = findInChain(e, t -> t instanceof InvalidFileHeaderException);
    if (headerError.isPresent()) {
      return headerError.get().getMessage();
    }

    // DB 단계 데이터 오류(SQLState 22xxx)는 원인 체인의 SQLState 로 먼저 판정한다 — 메시지 문자열 매칭(아래 "Connection" 등)은
    // 예외 메시지에 실린 SQL 문 텍스트에 걸릴 수 있어 순서상 앞에 둔다(WD-96).
    // 사유 문장은 행 검증이 빠뜨린 값(메타데이터와 물리 타입 불일치 등)이 INSERT 에서 실패한 경우에도 무엇을 고칠지 알려 준다.
    String dataErrorReason = DataExceptionTranslator.describe(e);
    if (dataErrorReason != null) {
      return "데이터 오류로 임포트에 실패했습니다: " + dataErrorReason + ". 파일의 값 또는 컬럼 설정을 확인해주세요.";
    }

    String msg = e.getMessage() != null ? e.getMessage() : "";

    // File not found / upload interrupted
    if (e instanceof java.nio.file.NoSuchFileException
        || msg.contains("NoSuchFileException")
        || msg.contains("Stream ended unexpectedly")) {
      return "파일 업로드가 중간에 실패했습니다. 다시 시도해주세요.";
    }

    // CSV/XLSX/XLSB parse errors
    if (msg.contains("ArrayIndexOutOfBoundsException") || msg.contains("Cannot parse")) {
      return "파일 형식이 올바르지 않습니다. CSV, XLSX, 또는 XLSB 파일을 확인해주세요.";
    }

    // Connection / timeout
    if (msg.contains("Connection") || msg.contains("Timeout") || msg.contains("timed out")) {
      return "데이터베이스 연결에 문제가 발생했습니다. 잠시 후 다시 시도해주세요.";
    }

    // Generic fallback — do not expose raw exception
    return "임포트 처리 중 오류가 발생했습니다. 관리자에게 문의해주세요.";
  }
}
