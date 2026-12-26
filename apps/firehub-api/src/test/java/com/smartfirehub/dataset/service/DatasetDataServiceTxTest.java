package com.smartfirehub.dataset.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.dto.SqlQueryRequest;
import com.smartfirehub.dataset.dto.SqlQueryResponse;
import com.smartfirehub.dataset.exception.SqlQueryException;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.QueryHistoryRepository;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TxRecordingInteractiveGate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 데이터셋 화면 SQL 실행의 트랜잭션 구간 검증(WD-207). Tibero 실행은 PG 트랜잭션 밖, 이력 저장은 안. PG 는 기존대로 한 트랜잭션. 실제 트랜잭션
 * 매니저를 쓰고 mock 이 호출 시점의 트랜잭션 여부를 기록한다.
 */
class DatasetDataServiceTxTest extends IntegrationTestBase {

  private static final SqlQueryRequest REQ = new SqlQueryRequest("SELECT 1", 100);

  @Autowired private PlatformTransactionManager transactionManager;

  private record Setup(
      DatasetDataService service,
      GuardedSqlExecutor executor,
      QueryHistoryRepository history,
      List<Boolean> judgeTx,
      List<Boolean> execTx,
      List<Boolean> saveTx,
      List<Boolean> gateTx) {}

  private Setup setup(boolean tibero) {
    PipelineDataSchema schema = mock(PipelineDataSchema.class);
    when(schema.isTibero()).thenReturn(tibero);
    when(schema.isExternalStore()).thenReturn(tibero);
    return setup(schema);
  }

  private Setup setup(PipelineDataSchema schema) {
    List<Boolean> judgeTx = new ArrayList<>();
    List<Boolean> execTx = new ArrayList<>();
    List<Boolean> saveTx = new ArrayList<>();
    DatasetRepository datasets = mock(DatasetRepository.class);
    when(datasets.findById(anyLong())).thenReturn(Optional.of(mock(DatasetResponse.class)));
    GuardedSqlExecutor executor = mock(GuardedSqlExecutor.class);
    SqlQueryResponse ok = new SqlQueryResponse("SELECT", List.of(), List.of(), 0, 1L, false, null);
    // WD-638: 판정(judge)은 허가·트랜잭션보다 먼저, 실행(executeJudged)은 판정 토큰 그대로 실행 구간에서.
    when(executor.judgeDatasetQuery(any(), anyString()))
        .thenAnswer(
            inv -> {
              judgeTx.add(TransactionSynchronizationManager.isActualTransactionActive());
              return mock(GuardedSqlExecutor.DatasetQueryJudgment.class);
            });
    when(executor.executeJudgedDatasetQuery(any(), anyInt(), any()))
        .thenAnswer(
            inv -> {
              execTx.add(TransactionSynchronizationManager.isActualTransactionActive());
              return ok;
            });
    QueryHistoryRepository history = mock(QueryHistoryRepository.class);
    doAnswer(
            inv -> {
              saveTx.add(TransactionSynchronizationManager.isActualTransactionActive());
              return null;
            })
        .when(history)
        .save(anyLong(), anyLong(), anyString(), any(), anyInt(), anyLong(), anyBoolean(), any());
    TxRecordingInteractiveGate gate = new TxRecordingInteractiveGate();
    DatasetDataService service =
        new DatasetDataService(
            datasets,
            mock(DatasetColumnRepository.class),
            mock(DataTableService.class),
            mock(DataTableRowService.class),
            executor,
            mock(ClearanceResolver.class),
            history,
            // 쓰기 대상 잠금(WD-666)은 실행기 mock 이 콜백을 부르지 않아 닿지 않는다.
            mock(DatasetDataWriteLock.class),
            new TransactionTemplate(transactionManager),
            schema,
            // 이 테스트는 SQL 실행 구간만 본다 — 행 변경 감사(WD-463)는 호출되지 않는다.
            mock(DatasetAuditRecorder.class),
            gate,
            mock(com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester.class));
    return new Setup(service, executor, history, judgeTx, execTx, saveTx, gate.acquireTx);
  }

  /** Tibero: 실행은 트랜잭션 밖, 이력 저장은 트랜잭션 안. */
  @Test
  void tibero_executesOutsideTx_historyInsideTx() {
    Setup s = setup(true);

    s.service().executeQuery(1L, REQ, 7L);

    assertThat(s.execTx()).containsExactly(false);
    assertThat(s.saveTx()).containsExactly(true);
    // WD-599: Tibero 는 PG 풀 커넥션을 쥐지 않으므로 동시 실행 허가를 얻지 않는다.
    assertThat(s.gateTx()).isEmpty();
    // WD-638: Tibero 는 허가 대기가 없어 판정은 트랜잭션 밖 한 번뿐이다.
    assertThat(s.judgeTx()).containsExactly(false);
  }

  /** MySQL(WD-1513): 실행은 트랜잭션 밖, 이력 저장은 안, 허가 없음, 판정은 한 번 — Tibero 와 같다. */
  @Test
  void mysql_executesOutsideTx_historyInsideTx_noPermit() {
    PipelineDataSchema mysql = mock(PipelineDataSchema.class);
    when(mysql.isTibero()).thenReturn(false);
    when(mysql.isMysql()).thenReturn(true);
    when(mysql.isExternalStore()).thenReturn(true);
    Setup s = setup(mysql);

    s.service().executeQuery(1L, REQ, 7L);

    assertThat(s.execTx()).containsExactly(false);
    assertThat(s.saveTx()).containsExactly(true);
    assertThat(s.gateTx()).isEmpty();
    assertThat(s.judgeTx()).containsExactly(false);
  }

  /** PG: 실행과 이력 저장이 같은 트랜잭션 안(기존 동작). */
  @Test
  void pg_executesAndSavesInSameTx() {
    Setup s = setup(false);

    s.service().executeQuery(1L, REQ, 7L);

    assertThat(s.execTx()).containsExactly(true);
    assertThat(s.saveTx()).containsExactly(true);
    // WD-638: 앞 판정은 허가·쓰기 트랜잭션보다 먼저 트랜잭션 밖에서(거부 403 이 허가를 기다리지 않게), 재판정은 실행 직전 쓰기 트랜잭션
    // 안에서(허가 대기 중 바뀐 등급·매핑을 반영 — 낡은 판정으로 실행하지 않게).
    assertThat(s.judgeTx()).containsExactly(false, true);
    // WD-599: 동시 실행 허가는 쓰기 트랜잭션을 열기 전(커넥션 없이) 한 번 얻는다.
    assertThat(s.gateTx()).containsExactly(false);
  }

  /** Tibero 판정이 예외(400/403)면 실행·기록 없이 그대로 올라간다. */
  @Test
  void tibero_judgementThrows_noHistory() {
    Setup s = setup(true);
    when(s.executor().judgeDatasetQuery(any(), anyString())).thenThrow(new SqlQueryException("거부"));

    assertThatThrownBy(() -> s.service().executeQuery(1L, REQ, 7L))
        .isInstanceOf(SqlQueryException.class);

    assertThat(s.execTx()).isEmpty();
    verify(s.history(), never())
        .save(anyLong(), anyLong(), anyString(), any(), anyInt(), anyLong(), anyBoolean(), any());
  }
}
