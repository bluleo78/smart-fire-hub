package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * 옮기기 트랜잭션 도우미({@code runInOneTransaction}) 단위 시험 — {@code finally} 의 자동 커밋 복원 실패가 본문의 원래 오류(또는 잠금
 * 안내 번역)를 가리지 않는지 본다. DB 없이 연결을 흉내 낸다.
 */
class MysqlDataTableStoreTransactionTest {

  /** 자동 커밋이 켜진 연결 — 맨 처음 끄기는 성공하고, finally 의 켜기({@code setAutoCommit(true)})만 실패한다. */
  private static Connection restoreFailingConn(Statement st) throws SQLException {
    Connection conn = mock(Connection.class);
    when(conn.getAutoCommit()).thenReturn(true);
    when(conn.createStatement()).thenReturn(st);
    doThrow(new SQLException("connection is closed")).when(conn).setAutoCommit(true);
    return conn;
  }

  /** 본문이 잠금 대기 초과(1205)로 실패하고 자동 커밋 복원도 실패해도 잠금 안내가 그대로 던져진다. */
  @Test
  void autoCommitRestoreFailure_doesNotMaskBusyTranslation() throws SQLException {
    Statement st = mock(Statement.class);
    Connection conn = restoreFailingConn(st);
    SQLException timeout = new SQLException("Lock wait timeout", "HY000", 1205);
    doThrow(timeout).when(st).executeUpdate(anyString());

    assertThatThrownBy(
            () -> MysqlDataTableStore.runInOneTransaction(conn, List.of("DELETE FROM t")))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(MysqlPipelineSql.OUTPUT_BUSY)
        .hasCause(timeout);
    verify(conn).rollback();
  }

  /** 본문 오류가 잠금 오류가 아니면 원래 SQLException 이 그대로 던져진다(복원 실패에 가려지지 않는다). */
  @Test
  void autoCommitRestoreFailure_doesNotMaskOriginalSqlError() throws SQLException {
    Statement st = mock(Statement.class);
    Connection conn = restoreFailingConn(st);
    SQLException dup = new SQLException("Duplicate entry", "23000", 1062);
    doThrow(dup).when(st).executeUpdate(anyString());

    assertThatThrownBy(
            () -> MysqlDataTableStore.runInOneTransaction(conn, List.of("DELETE FROM t")))
        .isSameAs(dup);
  }

  /** 성공 경로에서 복원이 실패해도(이미 커밋됨) 예외 없이 끝난다 — 경고만 남는다. */
  @Test
  void autoCommitRestoreFailure_afterCommit_isIgnored() throws SQLException {
    Connection conn = restoreFailingConn(mock(Statement.class));

    MysqlDataTableStore.runInOneTransaction(conn, List.of("DELETE FROM t"));

    verify(conn).commit();
  }
}
