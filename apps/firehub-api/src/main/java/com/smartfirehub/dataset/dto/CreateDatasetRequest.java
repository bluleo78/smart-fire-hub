package com.smartfirehub.dataset.dto;

import com.smartfirehub.global.validation.DescriptionLimits;
import com.smartfirehub.global.validation.TextRules;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

public record CreateDatasetRequest(
    // WD-2067: 폭 없는 공백·NBSP 만인 이름은 @NotBlank 가 놓친다 — 보이는 글자가 없으면 빈 이름과 같은 문구로 거절한다.
    @NotBlank
        @Pattern(
            regexp = TextRules.HAS_TEXT,
            message = "{jakarta.validation.constraints.NotBlank.message}")
        String name,
    @NotBlank String tableName,
    @Size(max = DescriptionLimits.MAX_LENGTH, message = DescriptionLimits.DATASET_TOO_LONG)
        String description,
    Long categoryId,
    String storageType,
    String originType,
    // WD-587: 요소(null)·요소 안 필드(@Valid 로 중첩 검증)를 요청 경계에서 400 으로 거부한다 — 그대로 두면 서비스 검증
    // (DataTableService.validateNewColumns)이 null 을 역참조해 500 이 났다. 기본 문구(WD-570)보다 구체적인 한국어 문구를
    // 명시한다. @Valid 는 목록이 아니라 요소 형식에 둔다 — Hibernate Validator 9 가 컨테이너(List)에 붙인 @Valid 를
    // 사용 중단(HV000271 경고)으로 보기 때문이다(WD-792). 중첩 검증 동작은 같다.
    List<
            @NotNull(message = DatasetColumnRequest.COLUMN_REQUIRED_MESSAGE) @Valid
            DatasetColumnRequest>
        columns,
    Long sourcePipelineStepId,
    String bucket, // FILE 전용: MinIO 버킷 (null이면 기본 버킷 사용)
    String prefix) { // 지정 불가(서버가 datasets/<id>/ 로 생성) — 값이 있으면 400 FILE_PREFIX_NOT_ALLOWED

  public CreateDatasetRequest {
    // 저장 방식 기본값: 행·열 테이블
    if (storageType == null) {
      storageType = "TABLE";
    }
    // 출처 기본값: 직접 수집 원본
    if (originType == null) {
      originType = "SOURCE";
    }
  }

  // 기존 8-인자 호출부(TABLE/DOCUMENT 등 bucket/prefix 불필요)와의 하위 호환용 보조 생성자.
  // FILE 데이터셋이 아닌 기존 호출부를 전부 수정하지 않기 위해 bucket/prefix 를 null 로 위임한다.
  public CreateDatasetRequest(
      String name,
      String tableName,
      String description,
      Long categoryId,
      String storageType,
      String originType,
      List<DatasetColumnRequest> columns,
      Long sourcePipelineStepId) {
    this(
        name,
        tableName,
        description,
        categoryId,
        storageType,
        originType,
        columns,
        sourcePipelineStepId,
        null,
        null);
  }
}
