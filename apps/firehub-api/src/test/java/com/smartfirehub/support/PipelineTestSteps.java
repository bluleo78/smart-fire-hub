package com.smartfirehub.support;

import static com.smartfirehub.jooq.Tables.PIPELINE_STEP;

import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import java.util.List;
import org.jooq.DSLContext;

/**
 * 시험용 최소 유효 스텝 모음(WD-1185).
 *
 * <p>스텝 0개 파이프라인은 저장 단계에서 거절되므로(400), 파이프라인 행만 필요한 시험 픽스처는 이 스텝 하나를 넣어 만든다. 입력 데이터셋이 없는 SQL {@code
 * SELECT 1 AS n} 스텝이라(별칭이 없으면 결과 열 이름 ?column? 이 거절된다) 별도 데이터셋 준비 없이 저장 검증을 통과하고, 실행돼도 python3 하위
 * 프로세스 없이 DB 안에서 바로 끝난다(WD-1185 리뷰 후속).
 *
 * <p>실행하면 러너가 출력용 TEMP 데이터셋(created_by = 실행 주체)을 만든다. 실행하는 시험은 정리 때 파이프라인을 {@code
 * PipelineService#deletePipelineUnchecked} 로 지워 TEMP 메타·물리 테이블까지 함께 없애야 사용자 삭제가 FK 로 막히지 않는다.
 */
public final class PipelineTestSteps {

  private PipelineTestSteps() {}

  /** 최소 유효 스텝 1개 — 이름 "init", 입력 없는 SQL {@code SELECT 1 AS n}(출력은 러너 자동 TEMP). */
  public static List<PipelineStepRequest> oneStep() {
    return List.of(
        new PipelineStepRequest(
            "init",
            null,
            "SQL",
            "SELECT 1 AS n",
            null,
            List.of(),
            List.of(),
            null,
            null,
            null,
            null,
            null));
  }

  /**
   * 파이프라인 행에 최소 스텝 1개(이름 "init", SQL "SELECT 1 AS n", 순서 0)를 직접 삽입한다(WD-1185).
   *
   * <p>서비스를 거치지 않고 행을 직접 넣는 픽스처용이다. 스텝 0개 파이프라인은 실행이 거절되므로, 실행 시 바로 끝나는 SQL SELECT 1 AS n 스텝을 둔다.
   */
  public static void insertMinimalStep(DSLContext dsl, long pipelineId) {
    dsl.insertInto(PIPELINE_STEP)
        .set(PIPELINE_STEP.PIPELINE_ID, pipelineId)
        .set(PIPELINE_STEP.NAME, "init")
        .set(PIPELINE_STEP.SCRIPT_TYPE, "SQL")
        .set(PIPELINE_STEP.SCRIPT_CONTENT, "SELECT 1 AS n")
        .set(PIPELINE_STEP.STEP_ORDER, 0)
        .execute();
  }
}
