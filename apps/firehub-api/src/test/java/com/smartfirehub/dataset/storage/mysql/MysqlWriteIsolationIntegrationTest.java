package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * MySQL 테넌트 쓰기 연결의 트랜잭션 격리 고정 시험(WD-1516) — 빈 출력에 겹친 REPLACE 의 안전(두 INSERT 가 gap 잠금으로 교착해 한쪽이 롤백)이
 * REPEATABLE READ 에 기대므로, 서버 기본이 READ COMMITTED 로 바뀐 상황에서도 풀 연결(자동 커밋·트랜잭션에 묶인)과 DDL 직결 연결 모두
 * REPEATABLE READ 여야 한다. 공유 컨테이너의 전역 값은 끝에 반드시 되돌린다. Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlWriteIsolationIntegrationTest extends MysqlTenantIntegrationTestBase {

  private String originalGlobalIsolation;

  @BeforeEach
  void serverDefaultToReadCommitted() {
    TenantContext.set(env.tenantId);
    originalGlobalIsolation = env.dbaQuery("SELECT @@global.transaction_isolation").get(0);
    env.dba("SET GLOBAL transaction_isolation = 'READ-COMMITTED'");
    // 이미 열린 풀 연결은 옛 기본을 이어받았을 수 있으므로 풀을 닫아 새 연결로 시작한다(다음 사용 때 다시 만든다).
    connections.closeAll();
  }

  @AfterEach
  void restoreServerDefault() {
    try {
      env.dba("SET GLOBAL transaction_isolation = '" + originalGlobalIsolation + "'");
    } finally {
      connections.closeAll();
    }
  }

  private static String isolationOf(java.sql.Connection c) throws java.sql.SQLException {
    try (Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT @@session.transaction_isolation")) {
      rs.next();
      return rs.getString(1);
    }
  }

  @Test
  void serverDefault_isReadCommittedForUnpinnedConnection() {
    // 전제 확인 — 고정이 없으면 새 연결은 서버 기본(READ COMMITTED)을 받는다.
    assertThat(env.dbaQuery("SELECT @@session.transaction_isolation"))
        .containsExactly("READ-COMMITTED");
  }

  @Test
  void pooledAutoCommitConnection_isRepeatableRead() {
    String level =
        connections.withUnboundRead(env.tenantId, MysqlWriteIsolationIntegrationTest::isolationOf);
    assertThat(level).isEqualTo("REPEATABLE-READ");
  }

  @Test
  void boundTransactionConnection_isRepeatableRead() {
    List<String> levels =
        fixtureTransactionTemplate.execute(
            status ->
                List.of(
                    connections.withDml(
                        env.tenantId, MysqlWriteIsolationIntegrationTest::isolationOf)));
    assertThat(levels).containsExactly("REPEATABLE-READ");
  }

  @Test
  void directDdlConnection_isRepeatableRead() {
    String level =
        connections.withDdl(env.tenantId, MysqlWriteIsolationIntegrationTest::isolationOf);
    assertThat(level).isEqualTo("REPEATABLE-READ");
  }
}
