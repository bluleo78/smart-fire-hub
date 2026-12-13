package com.smartfirehub.support;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalDbTarget;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.testcontainers.mysql.MySQLContainer;

/**
 * {@link MysqlTestContainer} 스모크 테스트(WD-1510) — 컨테이너가 뜨고 root(DBA)로 붙어 8.4 서버임을 확인한다. Docker 가 없는
 * 환경은 건너뛴다.
 */
class MysqlTestContainerTest {

  @Test
  void root_DBA로_붙으면_MySQL_8_4_서버다() throws Exception {
    Assumptions.assumeTrue(MysqlTestContainer.dockerAvailable(), "Docker 를 쓸 수 없어 건너뜀");

    try (Connection conn = MysqlTestContainer.openDba();
        Statement st = conn.createStatement();
        ResultSet rs = st.executeQuery("SELECT VERSION()")) {
      assertThat(rs.next()).isTrue();
      assertThat(rs.getString(1)).startsWith("8.4");
    }
  }

  @Test
  void dbaTarget은_MYSQL_백엔드와_컨테이너_주소를_담는다() {
    Assumptions.assumeTrue(MysqlTestContainer.dockerAvailable(), "Docker 를 쓸 수 없어 건너뜀");

    ExternalDbTarget target = MysqlTestContainer.dbaTarget();

    assertThat(target.backend()).isEqualTo(DataStoreBackend.MYSQL);
    assertThat(target.host()).isEqualTo(MysqlTestContainer.INSTANCE.getHost());
    assertThat(target.port())
        .isEqualTo(MysqlTestContainer.INSTANCE.getMappedPort(MySQLContainer.MYSQL_PORT));
    assertThat(target.database()).isEmpty();
    assertThat(MysqlTestContainer.dbaUser()).isEqualTo("root");
  }
}
