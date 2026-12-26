package com.smartfirehub.pipeline.service;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * WD-2065: {@link PipelineSecurityGate#recordStepDatasets} 의 입력 거르기 — 가드로 넘기기 전 null 원소를 빼고 빈 입력은
 * 넘기지 않는다.
 */
class PipelineSecurityGateRecordStepDatasetsTest {

  private final DatasetAccessGuard guard = mock(DatasetAccessGuard.class);
  private final PipelineSecurityGate gate =
      new PipelineSecurityGate(null, guard, null, null, null, null);

  /** 출력 없음 등으로 섞여 온 null 은 빼고 나머지만 남긴다. */
  @Test
  void dropsNullElements() {
    gate.recordStepDatasets(7L, Arrays.asList(1L, null, 2L));

    verify(guard).recordStepDatasets(7L, List.of(1L, 2L));
  }

  /** 남는 것이 없으면(빈 입력·null 뿐) 기록을 부르지 않는다. */
  @Test
  void emptyOrAllNull_recordsNothing() {
    gate.recordStepDatasets(7L, List.of());
    gate.recordStepDatasets(7L, Arrays.asList((Long) null));

    verifyNoInteractions(guard);
  }
}
