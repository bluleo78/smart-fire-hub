package com.smartfirehub.pipeline.service.step;

import com.smartfirehub.pipeline.service.ColumnInfo;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient;
import com.smartfirehub.pipeline.service.executor.ExecutionCancelCheck;
import java.util.List;

/**
 * db-executor 로 SQL 을 보내 실행하는 원격 저장소 방언(Tibero·MySQL, WD-1516)의 공통 계약.
 *
 * <p>PG 는 열 탐침·SQL 실행 싱크를 러너 {@code executeStep} 에 두어야 해서({@code SqlGateArchitectureTest}) 이 계약에 들지
 * 않는다. 원격 저장소 두 방언은 탐침·결과 컬럼 정규화·SQL 실행을 모두 db-executor 로 하고 PG 싱크를 부르지 않으므로, 러너는 {@code instanceof
 * RemoteStoreStepDialect} 하나로 갈라 백엔드마다 분기가 흩어지지 않는다 — 새 원격 백엔드가 늘어도 PG 로 조용히 떨어지지 않는다.
 *
 * <p>러너가 방언 구체 타입으로 부르던 세 곳({@code probeTibero}·{@code tiberoResultColumns}·{@code executeSql})과 같은
 * 집합이다.
 */
public interface RemoteStoreStepDialect extends StepDialect {

  /**
   * 결과 컬럼을 db-executor 로 탐지한다. 실패하면 PG 와 같은 접두({@code PipelineSqlErrorMessages#PROBE_PREFIX})의 번역
   * 문구로 단계를 실패시킨다.
   */
  DbExecutorClient.ProbeResult probeRemote(String sql);

  /** 탐침 결과를 임시 데이터셋 컬럼(메타데이터 이름·앱 타입)으로 바꾼다. 적재 문장이 읽을 수 없는 이름이면 TEMP 를 만들기 전에 안내하고 실패시킨다. */
  List<ColumnInfo> remoteResultColumns(DbExecutorClient.ProbeResult probe);

  /**
   * SQL 스텝을 db-executor 로 실행한다. 호출 전에 검증·보안 게이트·출력 등급 처리가 끝나 있어야 하고, 실행기 켬/끔과 무관하며 PG 실행기로 폴백하지
   * 않는다.
   *
   * @param run 실행 입력
   * @param cancel 협조적 취소 확인(WD-153) — 실행 요청 직전에 확인한다
   * @return 실행 로그
   */
  String executeSql(SqlStepRun run, ExecutionCancelCheck cancel);
}
