package com.smartfirehub.pipeline.service;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.service.DatasetDeleteLock;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.tibero.TiberoNames;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

@Service
@RequiredArgsConstructor
public class TempDatasetService {

  private final DatasetRepository datasetRepository;
  private final DatasetService datasetService;
  private final DatasetColumnRepository columnRepository;
  private final DataTableService dataTableService;

  /** 테넌트 저장소 판정 — Tibero 테넌트의 TEMP 테이블 이름 규칙(30자)을 고르는 데 쓴다. */
  private final PipelineDataSchema pipelineDataSchema;

  /** 자동 생성 데이터셋 이름 상한 — {@code dataset.name} 과 같은 값(VARCHAR(100)). */
  static final int MAX_NAME = 100;

  /** 넘치는 자동 이름의 스텝 이름을 미리 자르는 상한(코드 포인트) — 파이프라인 이름 쪽에도 자를 자리를 남기기 위한 값. */
  static final int MAX_STEP_NAME = 40;

  /** Find the dataset ID for an existing temp dataset linked to the given pipeline step (FK). */
  public Optional<Long> findExistingTempDataset(Long stepId) {
    return datasetRepository.findBySourcePipelineStepId(stepId);
  }

  /**
   * Compare existing dataset columns with the new column list. Returns true if schema has changed.
   * PK columns and import_id are excluded from comparison.
   *
   * <p>_updated_at은 여기서 별도로 제외하지 않는다. {@code newColumns}는 항상 {@code
   * PipelineAsyncRunner.renameReservedColumns}를 거친 뒤 이 메서드로 들어오므로(SELECT * 패스스루로 실제 소스 테이블의
   * _updated_at이 섞여 들어와도 이미 {@code updated_at_1}처럼 별칭 처리된 상태다), 이 목록에 리터럴 "_updated_at"이 나타날 일이 없다.
   * 또한 {@code existing}은 {@code dataset_column} 메타데이터에서 오는데, 이 테이블은 물리 시스템
   * 컬럼(id/created_at/_updated_at)을 애초에 행으로 갖지 않는다(사용자가 {@code DatasetColumnRequest}로 명시한 컬럼만 등록됨) —
   * created_at도 동일한 이유로 제외 목록에 없다. 사용자가 파이썬/API 스텝 출력 컬럼명을 직접 "_updated_at"으로 지정하는 예약어 오남용은 이 비교가
   * 아니라 저장소별 예약어 가드({@code DataTableStore#reservedColumnNames()} — PG 는 xmin 등 PG 시스템 컬럼 포함,
   * WD-564)에서 테이블 생성 시점에 걸린다.
   */
  public boolean hasSchemaChanged(Long datasetId, List<ColumnInfo> newColumns) {
    List<DatasetColumnResponse> existing = columnRepository.findByDatasetId(datasetId);
    List<String> existingPairs =
        existing.stream()
            .filter(c -> !c.isPrimaryKey() && !"import_id".equals(c.columnName()))
            .map(c -> c.columnName() + ":" + c.dataType())
            .sorted()
            .toList();
    List<String> newPairs =
        newColumns.stream().map(c -> c.name() + ":" + c.appType()).sorted().toList();
    return !existingPairs.equals(newPairs);
  }

  /**
   * 파이프라인 단계가 만드는 TEMP 데이터셋의 자동 이름 — 「파이프라인 이름 &gt; 단계 이름 (자동생성)」. 러너의 이름 대체값도 같은 규칙을 쓰도록 한곳에 둔다.
   * 합친 이름이 {@value #MAX_NAME}자 이하면 그대로 쓰고, 넘으면 스텝 이름은 {@value #MAX_STEP_NAME}자로 자르고(끝에 {@code …}),
   * 남으면 파이프라인 이름을 남은 길이에 맞춰 자른 뒤 {@code #<스텝 id>} 를 붙여 {@value #MAX_NAME}자 안으로 만든다 — 스텝 id 는 전역
   * 유일이라 자른 이름끼리 겹치지 않는다. 자르기는 코드 포인트 기준(이모지 등 서로게이트 쌍을 반으로 자르지 않는다).
   */
  static String datasetName(Long stepId, String pipelineName, String stepName) {
    String suffix = " (자동생성)";
    String combined = pipelineName + " > " + stepName + suffix;
    if (codePointLength(combined) <= MAX_NAME) return combined;
    String idPart = " #" + stepId;
    String step = stepName;
    if (codePointLength(step) > MAX_STEP_NAME) {
      step = truncate(step, MAX_STEP_NAME) + "…";
    }
    String rest = " > " + step + idPart + suffix;
    int budget = MAX_NAME - codePointLength(rest);
    if (codePointLength(pipelineName) <= budget) {
      return pipelineName + rest;
    }
    return truncate(pipelineName, budget - 1) + "…" + rest;
  }

  /** 문자열의 코드 포인트 수 — 길이 상한을 이모지 등 서로게이트 쌍을 한 문자로 세어 비교하기 위한 것. */
  private static int codePointLength(String s) {
    return s.codePointCount(0, s.length());
  }

  /** 코드 포인트 기준 절단 — 서로게이트 쌍을 반으로 자르지 않는다(길이 상한이 이미 충족하면 그대로 둔다). */
  private static String truncate(String s, int maxCodePoints) {
    if (codePointLength(s) <= maxCodePoints) return s;
    int i = 0, count = 0;
    while (i < s.length() && count < maxCodePoints) {
      int cp = s.codePointAt(i);
      i += Character.charCount(cp);
      count++;
    }
    return s.substring(0, i);
  }

  /** Create a new TEMP dataset for the given pipeline step and return its ID. */
  public Long createTempDataset(
      List<ColumnInfo> columns,
      Long pipelineId,
      String pipelineName,
      Long stepId,
      String stepName,
      Long userId) {

    // Tibero 는 식별자 30자 제한이라 PG 규칙(단계 이름 포함)을 못 쓴다 — 단계 id 기반의 안정적인 짧은 이름을 쓴다.
    String tableName =
        pipelineDataSchema.isTibero()
            ? TiberoNames.tempTableName(pipelineId, stepId)
            : "ptmp_" + pipelineId + "_" + sanitizeForTableName(stepName);
    String datasetName = datasetName(stepId, pipelineName, stepName);

    List<DatasetColumnRequest> columnRequests = toColumnRequests(columns);

    CreateDatasetRequest request =
        new CreateDatasetRequest(
            datasetName,
            tableName,
            "파이프라인 자동 생성 임시 데이터셋",
            null,
            "TABLE", // storage_type: 임시 데이터셋은 항상 물리 테이블
            "TEMP", // origin_type: 파이프라인 자동 생성
            columnRequests,
            stepId);

    // 예약 출처 필드(TEMP·스텝 id)는 러너 전용 진입점으로만 쓸 수 있다 — 일반 createDataset 은 거부한다.
    return datasetService.createPipelineTempDataset(request, userId).id();
  }

  /**
   * 새 TEMP 데이터셋 컬럼이 생성 검증({@link DataTableService#validateNewColumns})을 통과하는지 미리 확인한다. 스키마가 바뀐 TEMP
   * 는 "옛 것 삭제 → 새로 생성" 이라, 러너가 삭제 전에 불러 실패할 생성이면 옛 TEMP 를 그대로 둔다. 실제 생성과 같은 요청({@link
   * #toColumnRequests})으로 검증한다.
   *
   * <p>Tibero 테넌트는 추가로 모든 컬럼 이름을 {@link TiberoNames#validateUserName}(30자·예약어·스테이징 형식)으로 본다 — 이 검사는
   * 실제 생성 때 Tibero 저장소가 하므로, 여기서 먼저 하지 않으면 옛 TEMP 를 지운 뒤에야 실패해 이전 출력이 사라진다. MySQL·PG 는 공통 검증이 현재
   * 저장소의 예약 컬럼과 길이 한도를 이미 보므로 추가 검사가 없다.
   */
  public void validateColumnsForNewTemp(List<ColumnInfo> columns) {
    dataTableService.validateNewColumns(toColumnRequests(columns));
    if (pipelineDataSchema.isTibero()) {
      for (ColumnInfo column : columns) {
        TiberoNames.validateUserName(column.name());
      }
    }
  }

  /**
   * 스키마가 바뀐 러너 소유 TEMP 를 같은 데이터셋 id 그대로 새 열 구성으로 다시 만든다(WD-222). 삭제 후 생성은 화면 저장으로 출력 id 가 고정된 스텝에서
   * 출력 참조 거부로 실패하고 id 가 바뀌어 참조가 깨지므로 쓰지 않는다 — 근거는 {@link DatasetService#rebuildPipelineTempTable}.
   *
   * <p>옛 테이블은 보관본으로 옮겨 두고 되돌리기 재료를 돌려준다(WD-238) — 호출자(러너)는 스텝이 끝나면 반드시 {@link #commitRebuild} 또는
   * {@link #rollbackRebuild} 를 부른다.
   */
  public DatasetService.PipelineTempRebuild rebuildTempDataset(
      Long datasetId, List<ColumnInfo> columns) {
    return datasetService.rebuildPipelineTempTable(datasetId, toColumnRequests(columns));
  }

  /**
   * 기존 TEMP 를 쓰기 전에 크래시로 남은 재생성 보관본을 맞춘다(WD-256) — 러너가 스키마 비교({@link #hasSchemaChanged}) 전에 부른다. PG
   * 는 아무것도 하지 않는다.
   */
  public void reconcileTempDataset(Long datasetId) {
    datasetService.reconcilePipelineTempTable(datasetId);
  }

  /** 재생성한 TEMP 의 스텝이 성공했다 — 옛 테이블 보관본을 버린다(WD-238). */
  public void commitRebuild(DatasetService.PipelineTempRebuild rebuild) {
    datasetService.discardPipelineTempBackup(rebuild);
  }

  /** 재생성한 TEMP 의 스텝이 실패·취소됐다 — 이전 테이블·열 메타·등급을 되돌린다(WD-238). */
  public void rollbackRebuild(DatasetService.PipelineTempRebuild rebuild, long runAsUserId) {
    datasetService.restorePipelineTempTable(rebuild, runAsUserId);
  }

  /** TEMP 컬럼 정보를 데이터셋 컬럼 생성 요청으로 바꾼다 — 사전 검증과 실제 생성이 같은 요청을 쓰게 하는 단일 지점. */
  private static List<DatasetColumnRequest> toColumnRequests(List<ColumnInfo> columns) {
    return columns.stream()
        .map(
            c ->
                new DatasetColumnRequest(
                    c.name(), c.name(), c.appType(), null, true, false, null, false))
        .toList();
  }

  /**
   * 임시 데이터셋을 데이터셋 삭제 경로로 지운다 — 스키마가 바뀌었을 때(러너), 그리고 스텝·파이프라인을 지울 때(WD-170, PipelineService) 쓴다. 출력
   * 참조 거부는 호출자 트랜잭션을 롤백 전용으로 만들므로 호출자가 미리 걸러서 부른다.
   */
  public void deleteTempDataset(Long datasetId) {
    datasetService.deleteDataset(datasetId);
  }

  /**
   * 임시 데이터셋 여럿을 호출자 트랜잭션에서 한꺼번에 지운다(WD-170 의 일괄 삭제 경로, WD-629). 각 데이터셋의 테이블 DROP 이 커밋까지 ACCESS
   * EXCLUSIVE 를 쥐므로 여러 기존 테이블을 잠그는 셈이다 — 그래서 잠금 순서(데이터셋 행 → 테넌트 동기화 → 테이블)를 지켜야 출력 맞바꿈·동기화와 교착하지
   * 않는다(WD-666).
   *
   * <p>지울 행 전부를 삭제 잠금 증표({@link DatasetDeleteLock#acquire})로 먼저 잠그고, 그 증표를 삭제 본문({@link
   * DatasetService#deleteLockedDatasets})에 넘긴다(WD-674·WD-675). 동기화 잠금 시점과 트랜잭션 요구는 {@link
   * DatasetDeleteLock} 문서의 규칙대로다 — 트랜잭션 밖에서 부르면 {@link IllegalStateException}(WD-672). 기다리는 동안 이미
   * 지워진 행은 건너뛴다 — 그 id 로 삭제 본문을 부르면 404 가 합류한 호출자 트랜잭션을 롤백 전용으로 만들어 스텝·파이프라인 삭제까지 실패시키기 때문이다.
   */
  public void deleteTempDatasets(List<Long> datasetIds) {
    if (datasetIds.isEmpty()) {
      return;
    }
    DatasetDeleteLock lock = DatasetDeleteLock.acquire(datasetRepository, datasetIds);
    if (lock.lockedIds().isEmpty()) {
      return;
    }
    datasetService.deleteLockedDatasets(lock);
  }

  /**
   * Sanitize a step name to a safe PostgreSQL table name suffix. Converts to lowercase,
   * non-alphanumeric chars to underscores, deduplicates underscores, and appends a 4-char hash to
   * avoid collisions.
   *
   * <p>소문자화는 {@link Locale#ROOT} 로 한다(WD-635) — 기본 로캘이 터키어면 "I" 가 점 없는 "ı" 가 되어 밑줄로 바뀌므로 같은 스텝 이름이
   * 서버 로캘에 따라 다른 테이블 이름이 된다.
   */
  static String sanitizeForTableName(String stepName) {
    String sanitized =
        stepName
            .toLowerCase(Locale.ROOT)
            .replaceAll("[^a-z0-9]", "_")
            .replaceAll("_+", "_")
            .replaceAll("^_|_$", "");
    if (sanitized.isEmpty()) sanitized = "step";
    if (sanitized.length() > 30) sanitized = sanitized.substring(0, 30);
    String hash = Integer.toHexString(stepName.hashCode() & 0xFFFF);
    return sanitized + "_" + hash;
  }
}
